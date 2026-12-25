const providerRoot = document.createElement('section');
providerRoot.id = 'view-providers';
providerRoot.className = 'view';
providerRoot.innerHTML = `<div class="panel connection-directory"><div class="module-header"><h2>Add connection</h2><button type="button" class="secondary-button" data-view-target="connect-custom">Add by API address</button></div><div id="connectionDirectoryGroups"></div></div>
<div id="connectionWorkbench" hidden><div class="module-header connection-page-heading"><h2 id="connectionPageTitle"></h2><button id="returnToOnboarding" class="secondary-button hidden" type="button" data-action="resume-onboarding">Back to setup</button></div>
<div class="connection-kind-grid" role="tablist" aria-label="Connection method">
  <button class="connection-kind hidden" role="tab" tabindex="-1" aria-selected="false" data-connection-kind="account"><span class="connection-glyph" data-icon="link"></span><strong>Account sign-in</strong><small>Authorize in your browser</small></button>
  <button class="connection-kind" role="tab" tabindex="-1" aria-selected="false" data-connection-kind="harness"><span class="connection-glyph" data-icon="terminal"></span><strong>AI account on this computer</strong><small>Connect an installed AI tool and its signed-in account</small></button>
  <button class="connection-kind active" role="tab" tabindex="0" aria-selected="true" data-connection-kind="api"><span class="connection-glyph" data-icon="key"></span><strong>API key</strong><small>OpenAI, Anthropic, Google, Hugging Face, or compatible</small></button>
  <button class="connection-kind" role="tab" tabindex="-1" aria-selected="false" data-connection-kind="local"><span class="connection-glyph" data-icon="server"></span><strong>Local model app</strong><small>Ollama, LM Studio, or compatible</small></button>
  <button class="connection-kind" role="tab" tabindex="-1" aria-selected="false" data-connection-kind="device"><span class="connection-glyph" data-icon="device"></span><strong>This device</strong><small>Run a model on your phone or browser</small></button>
</div>
<p id="accountSignInAvailability" class="form-note" role="status" hidden></p>
<div class="provider-workbench">
  <form id="providerForm" class="panel stack-form"><div class="eyebrow">NEW CONNECTION</div><h3 id="providerFormTitle">Connect with an API key</h3>
    <label>1. Choose your service<span class="provider-choice-control"><span id="providerPresetMark" class="provider-mark-preview" hidden></span><select id="providerPreset"><option value="" selected disabled>Choose an API provider</option><option value="opencodezen">OpenCode Zen</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option><option value="google">Google Gemini</option><option value="hf">Hugging Face</option><option value="custom">Another compatible API</option></select></span></label>
    <label id="providerKeyLabel">2. Paste your API key<input id="providerKey" type="password" autocomplete="off" placeholder="Encrypted on this device"></label>
    <p id="providerHint" class="simple-callout"></p>
    <div id="providerHelpLinks" class="integration-help-links" aria-label="Setup help"></div>
    <details class="advanced-settings"><summary>Connection details</summary><div class="stack-form"><label>Name<input id="providerName" required maxlength="80"></label><label>API address<input id="providerAddress" required type="url"></label><label>API format<select id="providerStyle"><option value="openai-chat">OpenAI-compatible chat</option><option value="openai-responses">OpenAI Responses</option><option value="anthropic">Anthropic Messages</option><option value="google-gemini">Google Gemini</option></select></label><label>Output-token limit <small>Applies to connections created with this value. It limits reply output, not context size or account cost.</small><input id="providerMaxOutputTokens" type="number" min="1" max="32768" step="1" inputmode="numeric" placeholder="Provider default"></label><label>Estimated input-context token limit <small>Optional. Uses the existing estimate of about four characters per token across the prompt and conversation. Over-limit requests are rejected without shortening them. Image prompts are blocked while this limit is set because image tokens cannot be estimated here.</small><input id="providerMaxInputTokens" type="number" min="1" max="1000000" step="1" inputmode="numeric" placeholder="No limit"></label><label>Manual model IDs <small>Usually leave this blank.</small><textarea id="providerModels" rows="3" placeholder="Use only if this service cannot list its models"></textarea></label><label class="checkbox-control"><input id="providerImages" type="checkbox"> This service can also generate images</label></div></details>
    <button class="primary-button" type="submit">Connect and find models</button><p id="providerFeedback" role="status"></p>
  </form>
  <section id="onDevicePanel" class="panel hidden"><div class="eyebrow">BROWSER-NATIVE AI</div><h3>Run a model on this device</h3><p class="panel-copy">No API key and no cloud request. Your browser downloads the selected model once, keeps it in its own private storage, and runs it with your device GPU. The first download can be large.</p><div id="onDeviceSupport" class="simple-callout">Checking whether this browser can run WebGPU…</div><div class="stack-form"><label for="onDeviceModelSearch">Find another model<input id="onDeviceModelSearch" type="search" autocomplete="off" spellcheck="false" placeholder="Search model names"></label><p id="onDeviceModelChoices" class="form-note" aria-live="polite"></p><label for="onDeviceModel">Choose a model<select id="onDeviceModel" disabled><option>Checking supported models…</option></select></label><div id="onDeviceModelInfo" class="model-device-info"></div><small class="form-note">Smaller models use less storage and memory, but may follow complex instructions less reliably. Choose a larger chat model only if this device can run it.</small></div><div class="form-actions"><button class="secondary-button" type="button" data-on-device-refresh>Refresh supported models</button><button class="primary-button" type="button" data-on-device-add disabled>Use this model</button><button class="ghost-button" type="button" data-on-device-clear disabled>Remove download</button></div><p id="onDeviceFeedback" role="status"></p><div class="form-actions"><button class="secondary-button hidden" type="button" data-on-device-cancel>Cancel</button><button class="secondary-button hidden" type="button" data-on-device-retry>Retry</button></div><small class="form-note">This is separate from Ollama and LM Studio. If WebGPU is unavailable, use a local model app or API connection instead.</small></section>
  <section id="harnessPanel" class="panel hidden">
    <header class="harness-setup-heading"><h3>Add a computer tool</h3><button class="secondary-button" type="button" data-harness-scan>Scan tools</button></header>
    <div id="harnessScanFeedback" role="status" class="microcopy"></div>
    <div id="harnessSetupList" class="harness-list"></div>
  </section>
  <section id="savedConnections" class="panel" aria-labelledby="savedConnectionsTitle">
    <div class="saved-connections-heading"><h3 id="savedConnectionsTitle">Your connections</h3><span id="accountSignInActions" hidden><button class="primary-button" type="button" data-chatgpt-connect hidden>Continue with ChatGPT</button><button class="primary-button" type="button" data-grok-connect hidden>Connect Grok account</button><button class="primary-button" type="button" data-huggingface-connect hidden>Connect Hugging Face account</button></span></div>

    <div id="chatGPTSignInPanel" hidden>
      <p id="chatGPTConnectionStatus" role="status"></p>
      <div id="providerSignInCode" hidden>
        <label for="providerSignInCodeValue">Device code</label>
        <div class="form-actions"><input id="providerSignInCodeValue" type="text" readonly autocomplete="off" spellcheck="false"><button type="button" class="secondary-button" data-copy-provider-sign-in-code>Copy code</button></div>
        <p class="form-note">If the provider asks for a code, enter this one. If it already shows a code, check that it matches before authorizing.</p>
      </div>
      <div class="form-actions"><a class="secondary-button hidden" id="chatGPTConsentLink" target="_blank" rel="noopener noreferrer">Open ChatGPT sign-in</a><button class="ghost-button hidden" type="button" data-chatgpt-cancel>Cancel</button></div>
    </div>
    <div id="harnessFeedback" role="status"></div>
    <div id="harnessList" class="harness-list" hidden></div>
    <div id="providerList"></div>
    <p id="providerListEmpty" class="empty-state" hidden>No saved connections yet.</p>
  </section>
</div><div id="connectionPageExtras"></div></div>`;
document.querySelector('.main-content').append(providerRoot);
const codexRoot = document.createElement('section');
codexRoot.id = 'view-codex-cli';
codexRoot.className = 'view workspace-view';
providerRoot.after(codexRoot);
const codexWindows = { primary: 'Primary', secondary: 'Secondary', monthly: 'Monthly' };
const codexPlans = { pro: 'Pro', business: 'Business', enterprise: 'Enterprise', education: 'Education', go: 'Go', plus: 'Plus', free: 'Free', free_workspace: 'Free workspace', guest: 'Guest', other: 'Other plans' };
const codexRefreshMs = 5 * 60 * 1000;
codexRoot.insertAdjacentHTML('beforeend', `<section class="codex-workspace">
  <header class="codex-toolbar">
    <h2>Codex accounts</h2>
    <button type="button" class="secondary-button" data-pool-refresh>Refresh pool</button>
    <button type="button" class="primary-button" data-codex-signin="">Add account</button>
    <button type="button" class="secondary-button" data-codex-signin="" data-signin-method="browser">Add with browser sign-in</button>
  </header>
  <div id="codexSignIn" role="status"></div>
  <p id="modelPoolStatus" role="status">Refresh to check the pool on this computer.</p>
  <p id="codexWorkspaceStatus" role="status"></p>
  <section id="codexPoolResults" aria-label="Pool accounts" hidden>
    <div id="codexRoutingIssue" class="form-note" hidden></div>
    <p id="codexPoolTotals" class="codex-pool-totals"></p>
    <p id="codexPoolCount" class="codex-pool-count" role="status"></p>
    <div class="codex-account-layout">
      <div class="codex-plan-list">
        ${Object.entries(codexPlans).map(([id, label]) => `<details class="codex-plan-group" data-codex-plan="${id}" open hidden>
          <summary>${label} <span></span></summary>
          <div class="codex-table-scroll">
            <table class="codex-plan-table" aria-label="${label} accounts">
              <thead><tr><th scope="col">Account</th><th scope="col">Quota left</th><th scope="col">Credits left</th><th scope="col">Status</th><th scope="col">Agent</th></tr></thead>
              <tbody></tbody>
            </table>
          </div>
        </details>`).join('')}
      </div>
      <aside id="codexAccountDetails" class="codex-account-details" aria-label="Account details" hidden>
        <div class="codex-details-bar"><h3>Account details</h3><button type="button" class="ghost-button" data-codex-close-details>Close</button></div>
        <div class="codex-details-content"></div>
      </aside>
    </div>
  </section>
  <details id="modelPoolControls" class="model-pool-controls hidden">
    <summary>Pool routing</summary>
    <div class="codex-routing-fields">
      <label>Routing<select id="modelPoolStrategy"><option value="capacity_weighted">Balance available capacity</option><option value="usage_weighted">Balance usage</option><option value="round_robin">Take turns</option><option value="relative_availability">Relative availability</option><option value="fill_first">Fill first</option><option value="sequential_drain">Drain in sequence</option><option value="reset_drain">Drain until reset</option><option value="single_account">Use a single account</option></select></label>
      <label class="checkbox-control"><input id="modelPoolSticky" type="checkbox"> Keep conversations on the same account when available</label>
      <button type="button" class="primary-button" data-pool-save>Save routing</button>
    </div>
    <p id="modelPoolAddress"></p>
  </details>
</section>`);
let modelPoolVersion = null;
let poolRefreshTimer;
let poolReadGeneration = 0;
let poolReadInFlight = false;
let poolWorkspaceRefreshIncomplete = false;
let poolLastCompletedAt = 0;
let codexPoolAccounts = [];
let codexSelectedAccountId = '';
let codexSelectedWorkspaceRef = '';
let poolStatusCheckedAt = 0;
let poolStatuses = new Map();
let poolStatusRequest = null;
let poolStatusTimer;
window.HexiGridPoolStatus = accountId => Date.now() - poolStatusCheckedAt < codexRefreshMs * 2 ? poolStatuses.get(accountId) || '' : '';
function standalonePairingHelp(kind) {
  const guide = kind === 'ilands' || kind === 'muse' ? kind : 'existingAgent';
  return `<p class="panel-copy">Create a Link in the HexiGrid Android or desktop app under Connections → Paired agents. To chat here, connect a model and choose it in Agents.</p>
    <div class="module-actions"><button type="button" class="primary-button" data-view-target="providers">Connect a model</button>
      <button type="button" class="secondary-button" data-action="open-guide-topic" data-guide="${guide}">Pairing guide</button></div>`;
}

function publishPoolStatuses(accounts) {
  poolStatuses = new Map(accounts.filter(account => account.id).map(account => [account.id, account.status || 'unknown']));
  poolStatusCheckedAt = Date.now();
  window.dispatchEvent(new CustomEvent('hexigrid:pool-status-changed'));
}
async function refreshSharedPoolStatuses() {
  clearTimeout(poolStatusTimer);
  if (window.HexiGridStandalone?.isActive()) return;
  if (!state.data?.agents?.some(agent => agent.codexPoolAccountId)) return;
  if (document.hidden || codexRoot.getClientRects().length) {
    poolStatusTimer = setTimeout(refreshSharedPoolStatuses, codexRefreshMs);
    return;
  }
  if (poolStatusRequest) return;
  if (Date.now() - poolStatusCheckedAt < codexRefreshMs) {
    poolStatusTimer = setTimeout(refreshSharedPoolStatuses, codexRefreshMs - (Date.now() - poolStatusCheckedAt));
    return;
  }
  const generation = poolReadGeneration;
  poolStatusRequest = api('/api/model-pool');
  try {
    const { pool } = await poolStatusRequest;
    if (generation !== poolReadGeneration) return;
    if (!Array.isArray(pool?.accounts)) throw new Error('Invalid pool status');
    publishPoolStatuses(pool.accounts);
  } catch {
    if (generation === poolReadGeneration) {
      poolStatuses = new Map(); poolStatusCheckedAt = 0;
      window.dispatchEvent(new CustomEvent('hexigrid:pool-status-changed'));
    }
  } finally {
    poolStatusRequest = null;
    poolStatusTimer = setTimeout(refreshSharedPoolStatuses, codexRefreshMs);
  }
}
let poolAgentLabelsPending = false;
function refreshPoolAgentLabels() {
  if (!state.data) return;
  if (state.activeView === 'overview') renderOverview();
  if (state.activeView === 'agents') {
    if (document.activeElement?.closest('#agentsList')) poolAgentLabelsPending = true;
    else { poolAgentLabelsPending = false; renderAgents(); }
  }
  if (state.activeView === 'tasks') window.dispatchEvent(new CustomEvent('hexigrid:tasks-synced'));
}
document.addEventListener('focusout', () => { if (poolAgentLabelsPending) setTimeout(refreshPoolAgentLabels, 0); });
window.addEventListener('hexigrid:pool-status-changed', refreshPoolAgentLabels);
window.addEventListener('hexigrid:view-change', () => {
  // Standalone has no local Codex pool. showView already rendered the roster.
  if (window.HexiGridStandalone?.isActive()) return;
  refreshPoolAgentLabels();
  void refreshSharedPoolStatuses();
});
window.addEventListener('hexigrid:rendered', () => { void refreshSharedPoolStatuses(); });
async function refreshModelPool(quiet = false) {
  clearTimeout(poolRefreshTimer);
  if (window.HexiGridStandalone?.isActive()) return;
  const generation = ++poolReadGeneration;
  poolReadInFlight = true;
  const target = document.querySelector('#modelPoolStatus');
  if (!quiet) {
    target.textContent = 'Checking local pool…';
    document.querySelector('#modelPoolControls').classList.add('hidden');
    modelPoolVersion = null;
  }
  try {
    const { pool } = await api('/api/model-pool');
    if (generation !== poolReadGeneration) return;
    const count = value => Number.isFinite(value) ? value.toLocaleString() : 'Unreported';
    const previous = new Map(codexPoolAccounts.map(account => [account.id, account.workspaceInfo]));
    codexPoolAccounts = pool.accounts.map(account => ({ ...account, workspaceInfo: previous.get(account.id)
      || (account.id ? { status: 'checking', workspaces: [] } : undefined) }));
    publishPoolStatuses(pool.accounts);
    target.textContent = `Pool checked ${new Date().toLocaleString()} · Checks every 5 minutes`;
    document.querySelector('#codexPoolTotals').textContent = `Past 7 days · ${count(pool.usage.requests)} requests · ${count(pool.usage.tokens)} tokens · ${count(pool.usage.cachedInputTokens)} cached input tokens · ${count(pool.usage.errors)} errors`;
    renderCodexAccounts();
    document.querySelector('#codexPoolResults').hidden = false;
    if (!quiet || modelPoolVersion === null) {
      modelPoolVersion = pool.settings.version;
      document.querySelector('#modelPoolStrategy').value = pool.settings.routingStrategy || '';
      document.querySelector('#modelPoolSticky').checked = pool.settings.stickyThreadsEnabled;
      document.querySelector('#modelPoolAddress').textContent = `For model connections, use ${pool.inferenceBaseUrl}. The pool may require its own API key; store it using HexiGrid’s protected key field.`;
      document.querySelector('#modelPoolControls').classList.remove('hidden');
    }
    await refreshCodexWorkspaces(generation);
  } catch (error) {
    if (generation === poolReadGeneration) {
      poolStatuses = new Map(); poolStatusCheckedAt = 0;
      window.dispatchEvent(new CustomEvent('hexigrid:pool-status-changed'));
      for (const account of codexPoolAccounts) {
        if (account.workspaceInfo) account.workspaceInfo = { ...account.workspaceInfo, status: 'unavailable' };
      }
      document.querySelector('#codexWorkspaceStatus').textContent = '';
      if (codexPoolAccounts.length) renderCodexAccounts();
      target.textContent = codexPoolAccounts.length
        ? `Refresh failed. Showing the last reported usage. ${error.message}`
        : error.message;
    }
  }
  finally {
    if (generation === poolReadGeneration) poolReadInFlight = false;
    if (generation === poolReadGeneration) poolRefreshTimer = setTimeout(function updateVisiblePool() {
      if (!codexRoot.getClientRects().length) return;
      if (document.hidden) {
        poolRefreshTimer = setTimeout(updateVisiblePool, codexRefreshMs);
      } else void refreshModelPool(true);
    }, codexRefreshMs);
  }
}
async function refreshCodexWorkspaces(generation) {
  const status = document.querySelector('#codexWorkspaceStatus');
  const accounts = codexPoolAccounts.filter(account => account.id);
  if (!accounts.length) {
    poolWorkspaceRefreshIncomplete = false;
    poolLastCompletedAt = Date.now();
    status.textContent = '';
    return;
  }
  status.textContent = 'Checking workspace plans and allowances…';
  let index = 0;
  let unsupported = false;
  const results = new Map();
  async function worker() {
    while (index < accounts.length && generation === poolReadGeneration && !unsupported && !document.hidden && codexRoot.getClientRects().length) {
      const account = accounts[index++];
      try {
        const { workspaceInfo } = await api(`/api/model-pool/accounts/${encodeURIComponent(account.id)}/workspaces`);
        if (generation !== poolReadGeneration) return;
        results.set(account.id, workspaceInfo);
        account.workspaceInfo = workspaceInfo;
        if (!document.hidden && codexRoot.getClientRects().length) renderCodexAccounts();
        if (!workspaceInfo.supported) unsupported = true;
      } catch (error) {
        if (generation !== poolReadGeneration) return;
        if (error?.status === 404 || error?.status === 405) unsupported = true;
        results.set(account.id, { supported: true, status: 'unavailable', workspaces: [] });
        account.workspaceInfo = results.get(account.id);
        if (!document.hidden && codexRoot.getClientRects().length) renderCodexAccounts();
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, accounts.length) }, worker));
  if (generation !== poolReadGeneration) return;
  if (document.hidden || !codexRoot.getClientRects().length) {
    poolWorkspaceRefreshIncomplete = true;
    return;
  }
  poolWorkspaceRefreshIncomplete = false;
  poolLastCompletedAt = Date.now();
  for (const account of accounts) {
    account.workspaceInfo = results.get(account.id) || { supported: false, status: 'unavailable', workspaces: [] };
  }
  renderCodexAccounts();
  if (unsupported) {
    status.textContent = 'Some workspace details need the updated HexiGrid and Codex pool connection.';
  } else {
    const missing = accounts.filter(account => account.workspaceInfo?.status !== 'checked').length;
    status.textContent = missing ? `Workspace details unavailable for ${missing} account${missing === 1 ? '' : 's'}.` : `Workspace plans checked ${new Date().toLocaleString()}`;
  }
}
function resumeVisibleCodexPool() {
  if (!poolReadInFlight && !document.hidden && codexRoot.getClientRects().length &&
      (poolWorkspaceRefreshIncomplete || (poolLastCompletedAt && Date.now() - poolLastCompletedAt >= codexRefreshMs))) {
    void refreshModelPool(true);
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshSharedPoolStatuses();
  resumeVisibleCodexPool();
});
codexRoot.addEventListener('click', async event => {
  const button = event.target.closest('[data-pool-refresh], [data-pool-save], [data-codex-open-account], [data-codex-close-details]');
  if (!button || button.disabled) return;
  if (button.hasAttribute('data-codex-close-details') || button.hasAttribute('data-codex-open-account')) {
    const accountId = button.dataset.codexOpenAccount;
    const previous = codexSelectedAccountId;
    const previousWorkspace = codexSelectedWorkspaceRef;
    const workspace = button.dataset.codexWorkspace || '';
    const open = accountId && (accountId !== previous || workspace !== previousWorkspace);
    codexSelectedAccountId = open ? accountId : '';
    codexSelectedWorkspaceRef = open ? workspace : '';
    renderCodexAccounts();
    if (codexSelectedAccountId) codexRoot.querySelector('[data-codex-close-details]').focus({ preventScroll:true });
    else codexAccountButton(previous, previousWorkspace)?.focus({ preventScroll:true });
    return;
  }
  button.disabled = true;
  try {
    if (button.hasAttribute('data-pool-refresh')) {
      await refreshModelPool();
    }
    else {
      if (!modelPoolVersion) throw new Error('Refresh the pool before changing routing.');
      if (!await userConfirm('Update account pool routing?', 'This changes which eligible account handles future requests. Existing account limits still apply.', 'Save routing')) return;
      await api('/api/model-pool/routing', { method: 'POST', body: JSON.stringify({ routingStrategy: document.querySelector('#modelPoolStrategy').value, stickyThreadsEnabled: document.querySelector('#modelPoolSticky').checked, expectedVersion: modelPoolVersion, approved: true }) });
      notify('Pool routing saved.'); await refreshModelPool();
    }
  } catch (error) {
    if (button.hasAttribute('data-pool-refresh')) notify(error.message, true);
    else { notify(error.message, true); await refreshModelPool(); }
  }
  finally { button.disabled = false; }
});
providerRoot.querySelector('#providerImages')?.closest('label')?.insertAdjacentHTML('afterend', '<label class="checkbox-control"><input id="providerSpeech" type="checkbox"> This service has an OpenAI-compatible text-to-speech endpoint</label><label class="checkbox-control"><input id="providerRealtime" type="checkbox"> This service supports OpenAI-compatible realtime voice calls</label>');

function capabilityLabel(capability) {
  return ({ chat: 'chat', image: 'images', speech: 'speech', realtime: 'realtime voice' })[capability] || capability;
}

const providerNav = document.createElement('button');
providerNav.type = 'button'; providerNav.className = 'nav-item'; providerNav.dataset.view = 'providers';
providerNav.setAttribute('aria-label', 'AI providers'); providerNav.title = 'AI providers';
providerNav.innerHTML = '<span class="nav-icon" data-icon="link" aria-hidden="true"></span><span class="nav-label">AI providers</span>';
document.querySelector('[data-view="settings"]').after(providerNav);

const providerPresets = {
  glm: { name:'GLM / Z.ai', address:'https://api.z.ai/api/paas/v4', style:'openai-chat', key:'Z.ai API key', hint:'Use the model IDs from Z.ai if model discovery is unavailable for your endpoint.', official:'https://docs.z.ai/guides/overview/quick-start' },
  deepseek: { name:'DeepSeek', address:'https://api.deepseek.com', style:'openai-chat', key:'DeepSeek API key', hint:'HexiGrid asks DeepSeek which models your key can use.', official:'https://api-docs.deepseek.com/api/list-models/' },
  grok: { name:'Grok / xAI', address:'https://api.x.ai/v1', style:'openai-chat', key:'xAI API key', hint:'HexiGrid finds chat and Imagine models automatically. Use Tools & integrations → Image generator and choose Image or Video. API charges may apply.', official:'https://docs.x.ai/' },
  opencodezen: { name:'OpenCode Zen', address:'https://opencode.ai/zen/v1', style:'openai-responses', key:'2. Paste your OpenCode Zen API key', hint:'Zen API requests can cost money. For free OpenCode chat, choose OpenCode CLI on a computer. Connecting a key will not select a paid model.', guide:'openCodeZen', official:'https://opencode.ai/docs/console/models/' },
  openai: { name:'OpenAI', address:'https://api.openai.com/v1', style:'openai-responses', key:'2. Paste your OpenAI API key', hint:'Connect to see the models available with your OpenAI API key.', guide:'openai', official:'https://platform.openai.com/docs/quickstart' },
  anthropic: { name:'Anthropic', address:'https://api.anthropic.com/v1', style:'anthropic', key:'2. Paste your Anthropic API key', hint:'HexiGrid asks Anthropic which models this key can use.', guide:'anthropic', official:'https://platform.claude.com/docs/en/api/overview' },
  google: { name:'Google Gemini', address:'https://generativelanguage.googleapis.com/v1beta', style:'google-gemini', key:'2. Paste your Gemini API key', hint:'This connects Gemini models. Google Drive backup is a separate optional connection.', guide:'gemini', official:'https://ai.google.dev/gemini-api/docs/api-key' },
  hf: { name:'Hugging Face', address:'https://router.huggingface.co/v1', style:'openai-chat', key:'2. Paste your Hugging Face token', hint:'HexiGrid asks the Hugging Face router which models your token can use.', guide:'huggingface', official:'https://huggingface.co/docs/hub/models-inference' },
  ollama: { name:'Ollama', address:'http://127.0.0.1:11434/v1', style:'openai-chat', key:'2. API key (usually leave blank)', hint:'Start Ollama first. HexiGrid finds the models installed in it.', guide:'ollama', official:'https://docs.ollama.com/quickstart' },
  lmstudio: { name:'LM Studio', address:'http://127.0.0.1:1234/v1', style:'openai-chat', key:'2. API key (usually leave blank)', hint:'Start the local server in LM Studio first. HexiGrid finds the models it exposes.', guide:'lmstudio', official:'https://lmstudio.ai/docs/developer/core/server' },
  localcustom: { name:'Local model server', address:'http://127.0.0.1:8080/v1', style:'openai-chat', key:'2. API key (if your server requires one)', hint:'Change the local address under Connection details if needed.', guide:'compatibleLocal' },
  custom: { name:'Compatible API', address:'', style:'openai-chat', key:'2. API key (if required)', hint:'Open Connection details once to enter the service address. Models are found automatically when supported.', guide:'compatibleApi' }
};

const onDeviceCatalog = { capabilities: null, models: [], selected: '', cache: { modelId: '', status: 'unknown' } };
let lastOnDeviceAttempt = '';
let onDeviceSetupModelId = '';
let onDeviceSetupPending = false;
const useNativeModelSetup = () => window.Capacitor?.getPlatform?.() === 'android' && isStandaloneBrowser();

window.addEventListener('hexigrid:on-device-load-state', (event) => {
  const detail = event.detail || {};
  if (detail.modelId && detail.modelId !== onDeviceSetupModelId && !onDeviceSetupPending) onDeviceSetupModelId = '';
  if (detail.modelId) lastOnDeviceAttempt = detail.modelId;
  const cancel = document.querySelector('[data-on-device-cancel]');
  const retry = document.querySelector('[data-on-device-retry]');
  cancel.classList.toggle('hidden', detail.cancel !== true);
  retry.classList.toggle('hidden', detail.retry !== true || !lastOnDeviceAttempt);
  if (detail.message) document.querySelector('#onDeviceFeedback').textContent = detail.message;
  else if (detail.state === 'loading') document.querySelector('#onDeviceFeedback').textContent = 'Downloading the on-device model…';
  else if (detail.state === 'ready' && !onDeviceSetupPending) document.querySelector('#onDeviceFeedback').textContent = 'The on-device model is ready.';
});

window.addEventListener('hexigrid:on-device-progress', ({ detail }) => {
  if (!onDeviceSetupPending || !onDeviceSetupModelId || !Number.isFinite(detail?.progress)) return;
  const feedback = document.querySelector('#onDeviceFeedback');
  const message = `Preparing the on-device model… ${Math.floor(detail.progress * 20) * 5}%`;
  if (feedback.textContent !== message) feedback.textContent = message;
});

function onDeviceBrowserId() {
  const key = 'hexigrid-on-device-browser-id';
  let value = localStorage.getItem(key);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{7,120}$/.test(String(value || ''))) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    value = `browser-${[...bytes].map((item) => item.toString(16).padStart(2, '0')).join('')}`;
    localStorage.setItem(key, value);
  }
  return value;
}

function onDeviceChatModels(models) {
  return models.filter((model) => !/\b(?:embed|embedding|rerank)\b/i.test(`${model.id} ${model.label}`));
}

function onDeviceRecommendedModels(models) {
  const chatModels = onDeviceChatModels(models);
  const lightweight = chatModels.filter((model) => model.lowResource);
  return (lightweight.length ? lightweight : chatModels)
    .slice()
    .sort((left, right) => (left.vramRequiredMB || Infinity) - (right.vramRequiredMB || Infinity))
    .slice(0, 8);
}

function onDeviceVisibleModels(models, query) {
  const chatModels = onDeviceChatModels(models);
  if (!String(query || '').trim()) return onDeviceRecommendedModels(chatModels);
  const search = String(query).trim().toLocaleLowerCase();
  return chatModels
    .filter((model) => `${model.label} ${model.id}`.toLocaleLowerCase().includes(search))
    .sort((left, right) => (left.vramRequiredMB || Infinity) - (right.vramRequiredMB || Infinity));
}

function renderOnDeviceCatalog() {
  const support = document.querySelector('#onDeviceSupport');
  const select = document.querySelector('#onDeviceModel');
  const search = document.querySelector('#onDeviceModelSearch');
  const choices = document.querySelector('#onDeviceModelChoices');
  const add = document.querySelector('[data-on-device-add]');
  const clear = document.querySelector('[data-on-device-clear]');
  const info = document.querySelector('#onDeviceModelInfo');
  if (!support || !select || !add || !clear || !info) return;
  const capabilities = onDeviceCatalog.capabilities;
  support.className = `simple-callout${capabilities?.supported ? '' : ' error-message'}`;
  support.textContent = capabilities?.supported ? 'WebGPU is available. Start with a lower-resource chat model; device memory and speed still vary.' : (capabilities?.reason || 'This browser cannot run on-device models yet.');
  const visibleModels = onDeviceVisibleModels(onDeviceCatalog.models, search?.value);
  if (!onDeviceCatalog.models.some((model) => model.id === onDeviceCatalog.selected)) {
    const recommended = onDeviceRecommendedModels(onDeviceCatalog.models);
    onDeviceCatalog.selected = recommended.find((model) => /SmolLM2-360M-Instruct-q4f16_1/i.test(model.id))?.id || recommended[0]?.id || '';
  }
  select.innerHTML = visibleModels.map((model) => `<option value="${escapeHtml(model.id)}">${escapeHtml(model.label)}</option>`).join('') || '<option value="">No matching chat models</option>';
  select.disabled = onDeviceSetupPending || !visibleModels.length;
  select.value = visibleModels.some((model) => model.id === onDeviceCatalog.selected) ? onDeviceCatalog.selected : '';
  if (choices) choices.textContent = search?.value.trim()
    ? `${visibleModels.length} matching chat model${visibleModels.length === 1 ? '' : 's'}${visibleModels.length ? ' · sorted by estimated graphics memory' : ''}`
    : `Showing ${visibleModels.length} lower-resource chat models. Search to explore more chat models.`;
  const model = visibleModels.find((item) => item.id === select.value);
  const cacheStatus = model && onDeviceCatalog.cache.modelId === model.id ? onDeviceCatalog.cache.status : 'unknown';
  const cacheMessage = cacheStatus === 'cached' ? 'Model files are already saved on this device.'
    : cacheStatus === 'empty' ? (useNativeModelSetup() ? 'Choose Download and use to prepare this model before chatting.' : 'No downloaded files yet. They download when you send the first message.')
      : cacheStatus === 'error' ? 'Could not check for downloaded files. Refresh supported models to try again.'
        : 'Checking for downloaded files…';
  info.innerHTML = model ? `<strong>${escapeHtml(model.label)}</strong><span>${model.vramRequiredMB ? `About ${model.vramRequiredMB.toLocaleString()} MB graphics memory` : 'Memory requirement not published'} · ${model.lowResource ? 'lower-resource option' : 'larger model'}</span><small>${cacheMessage}</small>` : search?.value.trim() ? '<span>Choose a matching chat model to see its requirements.</span>' : '';
  add.disabled = onDeviceSetupPending || !model;
  if (useNativeModelSetup()) add.textContent = onDeviceSetupPending ? 'Preparing…' : cacheStatus === 'cached' ? 'Use this model' : 'Download and use';
  clear.disabled = onDeviceSetupPending || !model || cacheStatus !== 'cached';
}

async function refreshOnDeviceCache(modelId = onDeviceCatalog.selected) {
  if (!modelId) return;
  onDeviceCatalog.cache = { modelId, status: 'checking' };
  renderOnDeviceCatalog();
  try {
    if (typeof window.HexiGridOnDevice?.hasCachedModel !== 'function') throw new Error('Cache status is unavailable.');
    const cached = await window.HexiGridOnDevice.hasCachedModel(modelId);
    if (onDeviceCatalog.selected !== modelId) return;
    onDeviceCatalog.cache = { modelId, status: cached ? 'cached' : 'empty' };
  } catch {
    if (onDeviceCatalog.selected !== modelId) return;
    onDeviceCatalog.cache = { modelId, status: 'error' };
  }
  renderOnDeviceCatalog();
}

async function refreshOnDeviceCatalog() {
  const feedback = document.querySelector('#onDeviceFeedback');
  if (!window.HexiGridOnDevice?.supportedModels) {
    onDeviceCatalog.capabilities = { supported: false, reason: 'The browser inference module did not load. Refresh the page and try again.' };
    onDeviceCatalog.models = [];
    renderOnDeviceCatalog();
    return;
  }
  feedback.textContent = 'Checking this browser…';
  try {
    const result = await window.HexiGridOnDevice.supportedModels();
    onDeviceCatalog.capabilities = result;
    onDeviceCatalog.models = result.models || [];
    renderOnDeviceCatalog();
    await refreshOnDeviceCache();
    feedback.textContent = result.models?.length ? 'Choose a model, then add it to your connections.' : 'No on-device model is available in this browser.';
  } catch (error) {
    onDeviceCatalog.capabilities = { supported: false, reason: error.message };
    onDeviceCatalog.models = [];
    renderOnDeviceCatalog();
    feedback.textContent = error.message;
  }
}

async function addOnDeviceConnection(modelId = document.querySelector('#onDeviceModel').value) {
  if (onDeviceSetupPending) return;
  const native = useNativeModelSetup();
  const model = onDeviceCatalog.models.find((item) => item.id === modelId);
  const feedback = document.querySelector('#onDeviceFeedback');
  if (!model) return notify('Choose an on-device model first.', true);
  if (native && state.chatTurn) return notify('Finish the current reply before switching models.', true);
  onDeviceSetupPending = true;
  if (native) onDeviceSetupModelId = model.id;
  renderOnDeviceCatalog();
  feedback.textContent = native ? 'Preparing the on-device model…' : 'Adding the browser model…';
  try {
    const deviceId = onDeviceBrowserId();
    if (native) {
      await window.HexiGridOnDevice.retryLoad(model.id);
      if (onDeviceCatalog.selected === model.id) onDeviceCatalog.cache = { modelId: model.id, status: 'cached' };
    }
    const existing = native && state.data?.providers?.some((provider) =>
      provider.deviceId === deviceId && provider.kind === 'browser-webllm' && provider.enabled !== false && provider.modelIds?.includes(model.id));
    if (!existing) {
      const name = `${native ? 'This phone' : 'This browser'} · ${model.label}`;
      await api('/api/on-device/providers', { method: 'POST', body: JSON.stringify({ name, deviceId, models: [model] }) });
    }
    await refresh();
    onDeviceSetupModelId = '';
    feedback.textContent = native ? `${model.label} is ready. You can select it for an agent now.` : `${model.label} was added. The first message will download its files.`;
    if (!existing) notify('On-device model added.');
  } catch (error) { feedback.textContent = error.message; }
  finally { onDeviceSetupPending = false; renderOnDeviceCatalog(); }
}

async function clearOnDeviceDownload() {
  const model = onDeviceCatalog.models.find((item) => item.id === document.querySelector('#onDeviceModel').value);
  if (!model || !window.HexiGridOnDevice?.clearCache) return;
  if (!await userConfirm('Remove this model download?', 'The browser will need to download the model again before it can answer.', 'Remove', true)) return;
  const feedback = document.querySelector('#onDeviceFeedback');
  const button = document.querySelector('[data-on-device-clear]');
  button.disabled = true;
  feedback.textContent = 'Removing the browser model files…';
  try { await window.HexiGridOnDevice.clearCache(model.id); onDeviceCatalog.cache = { modelId: model.id, status: 'empty' }; feedback.textContent = 'The browser model download was removed.'; notify('On-device model removed from this browser.'); }
  catch (error) { feedback.textContent = error.message; }
  finally { renderOnDeviceCatalog(); }
}

let activeProviderKind = '';
const accountServices = {
  chatgpt: { name: 'ChatGPT', style: 'chatgpt-plan', view: 'connect-openai', origin: 'https://auth.openai.com', path: '/api/accounts/authorize' },
  grok: { name: 'Grok', style: 'grok-oauth', view: 'connect-grok', origin: 'https://accounts.x.ai', device: true, open: 'openGrokSignIn' },
  huggingface: { name: 'Hugging Face', style: 'huggingface-oauth', view: 'connect-hugging-face', origin: 'https://huggingface.co', device: true, open: 'openHuggingFaceSignIn' }
};
const accountConnectionStyles = Object.fromEntries(Object.values(accountServices).map(service => [service.view, service.style]));
const serviceForStyle = new Map(Object.entries(accountServices).map(([id, service]) => [service.style, { ...service, id }]));
let accountSignInAvailable = false;
let connectionPageVisit = 0;
let appliedProviderPreset = '';
let providerKeyDestination = '';
const connectionWorkbench = document.querySelector('#connectionWorkbench');
const customConnection = { view: 'connect-custom', label: 'Add by API address', preset: 'custom' };
let connectionGroups = [];
let activeConnectionPage;
let connectionPages = new Map();

function addConnectionPage(view, label) {
  let page = document.getElementById(`view-${view}`);
  if (!page) {
    page = document.createElement('section');
    page.id = `view-${view}`;
    page.className = 'view connection-page';
    page.dataset.connectionTitle = label;
    providerRoot.after(page);
  }
  return page;
}

function connectionPageForProvider(provider) {
  const account = serviceForStyle.get(provider.apiStyle);
  if (account) return account.view;
  if (provider.kind === 'browser-webllm') return 'connect-on-device';
  let url;
  try { url = new URL(provider.baseUrl); } catch { /* Older records can retain only their service name. */ }
  const legacyNames = { 'opencode zen': 'opencodezen', 'anthropic': 'anthropic', 'openai': 'openai',
    'google gemini': 'google', 'hugging face': 'hf', 'ollama': 'ollama', 'lm studio': 'lmstudio' };
  const legacyPreset = !url || provider.invalid ? legacyNames[provider.name?.trim().toLowerCase()] : '';
  const match = connectionGroups.flatMap(group => group.views).find(item => {
    if (legacyPreset) return item.preset === legacyPreset;
    const address = providerPresets[item.preset]?.address;
    if (!url || !address || item.preset === 'localcustom') return false;
    const preset = new URL(address);
    return item.local ? preset.port === url.port && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) : preset.hostname === url.hostname;
  });
  return match?.view || (provider.local ? 'connect-local-server' : '');
}

function modelLabelForSavedProvider(provider, modelId) {
  const model = modelId.slice(`provider:${provider.id}:`.length);
  return `${providerConnectionLabel(provider)} / ${provider.modelMeta?.find(item => item.id === model)?.label || model}`;
}

function savedProviderView(provider) {
  return connectionPageForProvider(provider) || `connect-saved-${provider.id.toLowerCase()}`;
}

function openSavedProviderConnection(provider) {
  const view = savedProviderView(provider);
  showView(connectionPages.has(view) ? view : 'providers');
  if (view === 'connect-opencode' || accountConnectionStyles[view] && provider.apiStyle !== accountConnectionStyles[view]) {
    setConnectionKind('api');
    renderProviders();
  }
  const card = [...document.querySelectorAll('#providerList [data-provider-id]')].find(item => item.dataset.providerId === provider.id);
  if (card) {
    if (card.tagName === 'DETAILS') card.open = true;
    (card.querySelector(':scope > summary') || card).focus();
    card.scrollIntoView({ block: 'nearest' });
  }
}

function renderConnectionDirectory() {
  if (!connectionGroups.length) return;
  const custom = (state.data?.providers || []).filter(provider => !connectionPageForProvider(provider) && /^[a-z0-9-]{2,120}$/i.test(provider.id)).map(provider => ({
    view: `connect-saved-${provider.id.toLowerCase()}`, label: provider.name, providerId: provider.id
  }));
  const keys = new Set(custom.map(item => item.view));
  for (const [view, item] of connectionPages) {
    if (item.providerId && !keys.has(view) && view !== state.activeView) {
      document.getElementById(`view-${view}`)?.remove();
      connectionPages.delete(view);
    }
  }
  for (const item of custom) {
    addConnectionPage(item.view, item.label).dataset.connectionTitle = item.label;
    connectionPages.set(item.view, item);
  }
  window.HexiGridNavigation?.setCustomConnections(custom);
  const groupList = document.querySelector('#connectionDirectoryGroups');
  const signature = JSON.stringify(custom.map(({ view, label }) => [view, label]));
  if (groupList.dataset.connections === signature) return;
  groupList.dataset.connections = signature;
  groupList.innerHTML = connectionGroups.map(group => `<section><h3>${group.label}</h3><div class="connection-directory-list">${[...group.views, ...(group.id === 'providers' ? custom : [])].map(item =>
    `<button type="button" class="secondary-button" data-view-target="${escapeHtml(item.view)}"><span class="connection-directory-label">${item.mark ? window.HexiGridProviderMarks.render(item.mark, true) : ''}${escapeHtml(item.label)}</span><span aria-hidden="true">›</span></button>`).join('')}</div></section>`).join('');
}
window.renderConnectionDirectory = renderConnectionDirectory;

function providerMethodAvailable(kind) {
  if (kind === 'harness') return isHostBrowser() && !isStandaloneBrowser();
  return true;
}

function canReconnectChatGPT() {
  return isStandaloneBrowser() ? Boolean(window.Capacitor?.isPluginAvailable?.('HexiChatGptSignIn') &&
    window.HexiGridAndroidProviderHttp && window.HexiGridAndroidProviderKeys) : isHostBrowser();
}

function canConnectGrok() {
  return isStandaloneBrowser() ? Boolean(window.HexiGridAndroidProviderHttp && window.HexiGridAndroidProviderKeys) : isHostBrowser();
}

function agentRecordOption(source) {
  const label = source === 'dot' ? 'Dot' : 'ChatGPT persona';
  return `<details class="panel connection-extra">
    <summary>Keep a copy of a ${label} in HexiGrid</summary>
    <p>Copy the prompt into one ${label}’s chat. Review the record it creates, then choose the file and a model here. Repeat separately for each profile.</p>
    <p>This saves the text in the record. Live messages, original files and images stay separate. The original account is unchanged.</p>
    <div class="module-actions">
      <button type="button" class="secondary-button" data-record-prompt="${source}">Copy record prompt</button>
      <button type="button" class="secondary-button" data-record-upload="${source}">Upload agent record</button>
      <input type="file" data-record-source="${source}" accept=".md,.markdown,.txt" hidden>
      <span role="status"></span>
    </div>
  </details>`;
}

function showConnectionPage(view, openCodexPool, connectionKind) {
  const visit = ++connectionPageVisit;
  const item = connectionPages.get(view);
  if (!item) { connectionWorkbench.hidden = true; activeConnectionPage = undefined; renderAccountSignIn(); return; }
  const page = document.getElementById(`view-${view}`);
  if (!page) return;
  activeConnectionPage = item;
  const service = serviceForStyle.get(accountConnectionStyles[view]);
  const accountAvailability = document.querySelector('#accountSignInAvailability');
  const savedConnections = document.querySelector('#savedConnections');
  const workbench = document.querySelector('.provider-workbench');
  accountSignInAvailable = false;
  accountAvailability.hidden = true;
  for (const button of document.querySelectorAll('#accountSignInActions button')) button.hidden = true;
  if (service) workbench.prepend(savedConnections);
  else workbench.append(savedConnections);
  page.prepend(connectionWorkbench);
  connectionWorkbench.hidden = false;
  document.querySelector('#connectionPageTitle').textContent = item.label;
  const methods = [...(service ? ['account'] : []),
    ...(item.preset ? [item.local ? 'local' : 'api'] : []),
    ...(item.harness ? ['harness'] : []), ...(item.kind ? [item.kind] : [])].filter(providerMethodAvailable);
  configureConnectionMethods(methods);
  activeProviderKind = '';
  const preferred = openCodexPool || item.harness === 'opencode' ? 'harness' : connectionKind;
  setConnectionKind(methods.includes(preferred) ? preferred : methods[0] || '');
  if (service) {
    const supported = service.id === 'chatgpt' ? canReconnectChatGPT() : canConnectGrok();
    const showAvailability = (available, failed = false) => {
      if (visit !== connectionPageVisit || activeConnectionPage !== item) return;
      accountSignInAvailable = available;
      document.querySelector('[data-' + service.id + '-connect]').hidden = !available;
      accountAvailability.hidden = available;
      if (!available) {
        const hint = service.id === 'huggingface'
          ? 'Use a Hugging Face token with Inference Providers access below.'
          : 'To sign in with ' + service.name + ', use the desktop or Android app. An API key is a separate option and may incur charges.';
        accountAvailability.textContent = failed
          ? 'Could not check ' + service.name + ' sign-in. Reopen this connection to try again.'
          : hint;
        const alternatives = methods.filter(method => method !== 'account');
        if (alternatives.length) {
          configureConnectionMethods(alternatives);
          if (activeProviderKind === 'account') setConnectionKind(alternatives[0]);
        }
      }
      renderProviders();
    };
    if (!supported || service.id === 'grok') showAvailability(supported);
    else void api('/api/providers/' + service.id + '-signin', { reportConnectivity: false })
      .then(({ available }) => showAvailability(available === true))
      .catch(() => showAvailability(false, true));
  }
  document.querySelector('#connectionPageExtras').replaceChildren();
  const extra = document.querySelector('#connectionPageExtras');
  if (openCodexPool && item.harness === 'codex') page.querySelector('.connection-pool').open = true;
  if (item.privatePairing && isStandaloneBrowser() && !window.HexiGridAndroidProviderHttp) {
    extra.innerHTML = standalonePairingHelp(item.privatePairing);
    if (item.privatePairing === 'dot') extra.insertAdjacentHTML('beforeend', agentRecordOption('dot'));
  } else if (item.privatePairing === 'dot') {
    extra.innerHTML = `<section class="panel connection-extra"><div class="module-header"><h3>Connect an existing Dot</h3><a class="secondary-button" href="https://chatgpt.com/dots" target="_blank" rel="noopener noreferrer">Open Dots</a></div>
      <p>For automatic replies, connect Gmail in your Dot’s ChatGPT settings. Choose a sender here and enter the inbox your Dot can read. You can use the same inbox for several Dots.</p>
      <button type="button" class="primary-button" data-dot-relay="start">Connect a Dot over HTTPS</button>
      <button type="button" class="secondary-button" data-dot-relay="sender">Add Gmail sender</button>
      <button type="button" class="secondary-button" data-dot-relay="stop">Stop Dot relay</button>
      <p role="status" data-dot-feedback></p>
      <p class="microcopy">Paste the invitation in your Dot’s private chat and enter its code here. Keep HexiGrid open. Each Dot has its own Link. Compare the items received below with what your Dot found.</p>
      <div id="platformLinkList"></div>
      <details><summary>Connection help</summary>
      <p>This PC keeps one HTTPS address through srv.us. Each Dot gets its own invitation and connection. Stopping the relay pauses all your HTTPS Dots. Your saved profiles stay paired.</p>
      <p>The Dot copies the profile, picture, memories, rules, goals, skills, projects and media it can access. Look in Dimensions → Synced agent projects and Entertainment → Media → Agent media. A media link points to an external file. For an interrupted transfer, select Copy reconnect instructions on the same profile and paste them in that Dot’s private chat.</p>
      <p>HexiGrid sends a wake notice from the Gmail sender you select. Allow sending email on Google’s permission screen. The receiving inbox is the one under ChatGPT → Plugins → Gmail. Chat text stays on the Link.</p>
      <p>Your Dot connects from its own cloud over HTTPS. For automatic replies, the invitation includes this PC’s public key so your Dot can verify signed questions. If your Dot has no vault, review the private file option when creating the invitation.</p>
      <p>Once your Dot confirms the Gmail watch and permission to reply here, select Message Dot and send a short question. Leave ChatGPT idle. Look for Signed Link on the answer in this chat.</p>
      <p>Wake notice sent means Gmail accepted the notification. If no answer arrives, check which Gmail inbox your Dot can read. On that Dot’s profile, check Automatic replies and paste Copy reconnect instructions in its private chat. This updates the watch to recognize the sender with or without a display name, across new email threads. Keep the same Link.</p>
      <p>If your Dot answers only in ChatGPT, check that it agreed to reply in HexiGrid. Its profile can still sync independently.</p>
      <p>If setup stopped before the first heartbeat, select Finish setup for the same profile. If you already paired, keep the saved connection. Send a message and choose Start and send when asked. For an older client, paste Copy reconnect instructions in its private chat and confirm Watch updated when the Dot is ready.</p></details>
      <details><summary>Connect using Tailscale</summary>
      <button type="button" class="secondary-button" data-provider-pair="dot">Copy Tailscale pairing prompt</button>
      <p role="status" data-dot-feedback></p>
      <p>The prompt includes the instructions for your Dot to build its own launcher. Paste once in its private chat. If the workspace is read-only, review the Dot’s write request.</p>
      <p>For first sign-in the Dot uses embedded Go tsnet. If an earlier system client failed before sign-in, resume with the same prompt. If the cloud denies access, keep the device state and check the permission it reports. A new invitation won’t grant cloud access.</p>
      <p>If a Tailscale relay is blocked after approval, keep the saved device and invitation. Ask the Dot for the blocked hostname and port so you can request access from the network provider. Once allowed, resume in the same chat. Only pair when the Dot can reach HexiGrid and save the connection securely.</p></details>
      ${isHostBrowser() ? `<details><summary>Pair on this PC</summary><p>In the ChatGPT desktop app, open your Dot’s profile → Computers. Allow this Dot to work on this PC and keep HexiGrid open.</p>
      <button type="button" class="secondary-button" data-dot-local>Pair on this PC</button><p role="status" data-dot-feedback></p></details>` : ''}
      </section>${agentRecordOption('dot')}`;
  } else if (view === 'connect-openai') {
    extra.innerHTML = agentRecordOption('chatgpt');
  } else if (item.privatePairing === 'cursor') {
    extra.innerHTML = '<section class="panel connection-extra"><div class="module-header"><h3>Connect an existing Cursor agent</h3><button type="button" class="secondary-button" data-provider-pair="cursor">Pair Link</button></div><p>Open the existing conversation in Cursor Agent. The terminal it uses needs Python, access to your private Tailscale link, and protected storage for the saved connection.</p><a class="secondary-button" href="https://cursor.com/download" target="_blank" rel="noopener noreferrer">Get Cursor</a><div id="platformLinkList"></div></section>';
  } else if (item.privatePairing) {
    const nativeIlands = item.privatePairing === 'ilands';
    const hermes = item.privatePairing === 'hermes';
    const phoneLink = !hermes && window.HexiGridAndroidProviderHttp && isStandaloneBrowser();
    const title = nativeIlands ? 'Connect a native iLander' : hermes ? 'Connect a Hermes agent' : 'Connect a Muse agent';
    const steps = phoneLink
      ? `Choose Pair Link, keep this phone online and select the profile. Paste the full invitation in the agent’s private ${nativeIlands ? 'iLands' : 'Muse'} chat. Allow profile sync to receive memories and files. Check Neural Map → Source coverage for what arrived.${nativeIlands ? ' The agent checks for messages when it wakes in iLands. For optional email wake, ask the iLander to confirm its own inbox and add your Gmail sender to its wake list. Wake notices contain IDs only. Replies return through the signed Link.' : ''}`
      : nativeIlands ? 'Pair Link creates your private invitation. Paste the whole message into this agent’s iLands chat. Keep HexiGrid open. Set up Gmail after pairing for automatic replies.' : hermes ? 'Use your existing Hermes profile with the local Windows terminal backend and Python. You can ask Hermes to check for HexiGrid messages during a turn.' : 'Choose Pair Link and paste the full invitation in the agent’s private Muse chat. It includes the instructions and client for a signed Link.';
    extra.innerHTML = `<section class="panel connection-extra"><div class="module-header"><h3>${title}</h3><button type="button" class="secondary-button" data-provider-pair="${item.privatePairing}">Pair Link</button></div><p>${steps}</p><div id="platformLinkList"></div></section>`;
    if (nativeIlands && !phoneLink) {
      const help = document.createElement('details');
      help.innerHTML = '<summary>Missing invitation, no sign-in link or “not authorized”?</summary><p>If your agent needs a code, paste the full unused message from Pair Link, including the last line. If you lost it or it expired, choose Pair Link again. Only share it with that agent.</p><p>For a stalled sign-in or download, send this check in the same chat. Setup help does not include an invitation.</p><button type="button" class="secondary-button">Copy setup help</button>';
      help.querySelector('button').onclick = async () => {
        const { ilandsSignInHelp } = await import('/ilands-private-link.mjs');
        if (await copyPlainText(ilandsSignInHelp, help)) notify('Setup help copied. Paste it in the same private iLands chat.');
      };
      extra.querySelector('#platformLinkList').before(help);
    }
  } else if (item.view === 'connect-gemini') {
    extra.innerHTML = '<section class="panel connection-extra"><h3>Gemini connections</h3><p>Use a Google AI Studio API key and select Connect and find models. Depending on your API access, Gemini supports chat and images, Gemini Omni generates video and Lyria generates music. Separate API charges may apply.</p><a class="secondary-button" href="https://aistudio.google.com/api-keys" target="_blank" rel="noopener noreferrer">Open AI Studio API keys</a><h4>Tools in the Gemini app</h4><p>In Gemini web, open Settings → Developer Mode → Create new. Gemini asks for an HTTPS MCP server URL reachable from Google. This HexiGrid installation does not provide a Gemini-compatible endpoint.</p><a class="secondary-button" href="https://gemini.google.com/" target="_blank" rel="noopener noreferrer">Open Gemini</a></section>';
  } else if (!methods.length && !item.providerId) {
    extra.innerHTML = '<p class="empty-state">Dedicated connection setup is unavailable.</p>';
  }
  renderProviders();
}

function configureConnectionMethods(methods) {
  const tabs = document.querySelector('.connection-kind-grid');
  tabs.hidden = methods.length < 2;
  const mediaHint = {
    'connect-hugging-face': {
      account: 'Connect your Hugging Face account for hosted chat.',
      api: 'Use a Hugging Face token with Inference Providers access.'
    },
    'connect-grok': {
      account: 'Grok chat. Use an API key for Imagine images and video.',
      api: 'Chat, images and video depending on xAI API access. Separate billing.'
    },
    'connect-openai': {
      account: 'Chat only. For images use Direct Codex CLI on desktop or an image API.',
      harness: 'Chat and images through a signed-in Codex CLI plan',
      api: 'Chat and GPT Image models with API access. Separate billing.'
    },
    'connect-claude': {
      harness: 'Claude Code for chat and coding. No built-in image or video generation.',
      api: 'Claude chat models. No built-in image or video generation.'
    }
  }[activeConnectionPage?.view];
  for (const tab of tabs.querySelectorAll('[data-connection-kind]')) {
    const note = tab.querySelector('small');
    if (note) {
      note.dataset.originalHint ??= note.textContent;
      note.textContent = mediaHint?.[tab.dataset.connectionKind] || note.dataset.originalHint;
    }
    tab.classList.toggle('hidden', !methods.includes(tab.dataset.connectionKind));
    const label = tab.querySelector('strong');
    if (tab.dataset.connectionKind === 'harness') label.textContent = ({ codex: 'Direct Codex CLI', opencode: 'OpenCode CLI' })[activeConnectionPage?.harness] || 'Computer tool';
    if (tab.dataset.connectionKind === 'api') label.textContent = `${({ openai: 'OpenAI ', opencodezen: 'Zen ' })[activeConnectionPage?.preset] || ''}API key`;
  }
}

function openConnectionSetup(kind) {
  activeConnectionPage = undefined;
  document.querySelector('[data-chatgpt-connect]').hidden = true;
  document.querySelector('[data-grok-connect]').hidden = true;
  document.querySelector('[data-huggingface-connect]').hidden = true;
  document.querySelector('#accountSignInAvailability').hidden = true;
  document.querySelector('.provider-workbench').append(document.querySelector('#savedConnections'));
  providerRoot.append(connectionWorkbench);
  connectionWorkbench.hidden = false;
  document.querySelector('#connectionPageTitle').textContent = 'Connection setup';
  configureConnectionMethods(['harness', 'api', 'local', 'device'].filter(providerMethodAvailable));
  document.querySelector('#connectionPageExtras').replaceChildren();
  setConnectionKind(kind);
  renderProviders();
}

function setConnectionKind(kind) {
  document.querySelectorAll('[data-connection-kind]').forEach((button) => { const active=button.dataset.connectionKind===kind; button.classList.toggle('active',active); button.setAttribute('aria-selected',String(active)); button.tabIndex=active?0:-1; });
  document.querySelector('#providerForm').classList.toggle('hidden', !['api', 'local'].includes(kind));
  document.querySelector('#onDevicePanel').classList.toggle('hidden',kind!=='device');
  document.querySelector('#harnessPanel').classList.toggle('hidden',kind!=='harness');
  document.querySelector('#accountSignInActions').hidden = kind !== 'account';
  document.querySelector('#savedConnectionsTitle').textContent = kind === 'account' ? 'Accounts' : 'Your connections';

  const workbench = document.querySelector('.provider-workbench');
  workbench.classList.toggle('account-method', kind === 'account');
  workbench.classList.toggle('hide-computer-connections', Boolean(accountConnectionStyles[activeConnectionPage?.view]) && kind !== 'harness');
  const pool = document.querySelector('#view-connect-openai .connection-pool');
  if (pool) pool.hidden = activeConnectionPage?.view === 'connect-openai' && kind !== 'harness';
  // Switching connection methods hides an open pool without a toggle event.
  if (pool?.open && kind === 'harness' && activeConnectionPage?.view === 'connect-openai') {
    queueMicrotask(resumeVisibleCodexPool);
  }
  if (kind !== activeProviderKind) {
    if (activeProviderKind) clearSavedProviderEditors();
    activeProviderKind = kind;
    const select = document.querySelector('#providerPreset');
    const service = activeConnectionPage?.preset;
    select.closest('label').hidden = Boolean(service);
    select.innerHTML = service ? `<option value="${service}">${escapeHtml(providerPresets[service].name)}</option>` : kind === 'local'
      ? '<option value="" selected disabled>Choose a local model app</option><option value="ollama">Ollama</option><option value="lmstudio">LM Studio</option><option value="localcustom">Another local model server</option>'
      : '<option value="" selected disabled>Choose an API provider</option><option value="opencodezen">OpenCode Zen</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option><option value="google">Google Gemini</option><option value="hf">Hugging Face</option><option value="custom">Another compatible API</option>';
    document.querySelector('#providerFormTitle').textContent = kind === 'local' ? 'Connect a local model app' : 'Connect with an API key';
    applyProviderPreset();
  }
  if (kind === 'device' && typeof refreshOnDeviceCatalog === 'function') refreshOnDeviceCatalog();
  renderAccountSignIn();
}

const accountSignIns = new Map();

// Only the page that started a hosted sign-in knows its cancellation ID.
// Opening the provider or suspending a phone must leave consent in progress.
window.addEventListener?.('pagehide', event => {
  if (event.persisted || !accountSignIns.size || isStandaloneBrowser()) return;
  for (const attempt of accountSignIns.values()) {
    if (!attempt.running || attempt.cancelled) continue;
    attempt.cancelled = true;
    void attempt.cancel();
  }
});

function visibleAccountSignIn() {
  return activeProviderKind === 'account' ? accountSignIns.get(activeConnectionPage?.view) : undefined;
}

function renderAccountSignIn() {
  const attempt = visibleAccountSignIn();
  const status = document.querySelector('#chatGPTConnectionStatus');
  const panel = status.parentElement;
  const link = document.querySelector('#chatGPTConsentLink');
  const codePanel = document.querySelector('#providerSignInCode');
  const code = document.querySelector('#providerSignInCodeValue');
  const copyCode = document.querySelector('[data-copy-provider-sign-in-code]');
  const cancel = document.querySelector('[data-chatgpt-cancel]');
  const pending = Boolean(attempt?.running && !attempt.cancelled);
  for (const button of document.querySelectorAll('#accountSignInActions button, [data-chatgpt-reconnect], [data-grok-reconnect], [data-huggingface-reconnect]')) {
    button.disabled = Boolean(attempt?.running);
  }
  panel.hidden = !attempt;
  status.textContent = attempt?.message || '';
  cancel.classList.toggle('hidden', !pending);
  link.classList.toggle('hidden', !pending || !attempt.url);
  link.removeAttribute('href');
  link.onclick = null;
  code.value = pending ? attempt.code || '' : '';
  codePanel.hidden = !code.value;
  copyCode.onclick = null;
  if (pending && attempt.url) {
    link.href = attempt.url;
    link.textContent = `Open ${attempt.name} sign-in`;
    if (attempt.nativeDeviceFlow) link.onclick = event => {
      event.preventDefault();
      void window.HexiGridAndroidProviderHttp[attempt.open](attempt.url).catch(error => notify(error.message, true));
    };
  }
  if (code.value) copyCode.onclick = async () => {
    if (visibleAccountSignIn() !== attempt || attempt.cancelled) return;
    if (await copyPlainText(attempt.code, panel)) notify('Device code copied.');
    else if (visibleAccountSignIn() === attempt && !attempt.cancelled) {
      code.focus();
      code.select();
      notify('Clipboard unavailable. Copy the selected code manually.', true);
    }
  };
}

function cancelVisibleAccountSignIn() {
  const attempt = visibleAccountSignIn();
  if (!attempt?.running || attempt.cancelled) return;
  attempt.cancelled = true;
  attempt.message = 'Cancelling sign-in…';
  renderAccountSignIn();
  void attempt.cancel();
}

async function startAccountConnection(button, service, providerId) {
  const { name, origin, path, device, open, view } = accountServices[service];
  if (accountSignIns.get(view)?.running) return;
  const nativeDeviceFlow = device && isStandaloneBrowser();
  const browserTab = service === 'chatgpt' && !isStandaloneBrowser() && !window.hexigridDesktop && typeof window.open === 'function'
    ? window.open('about:blank', '_blank') : null;
  if (browserTab) browserTab.opener = null;
  let browserOpened = false;
  const attempt = { name, open, nativeDeviceFlow, running: true, message: `Preparing ${name} sign-in…` };
  const call = (action, extra = {}) => api(`/api/providers/${service}-signin`, {
    method: 'POST', keepalive: action === 'cancel', body: JSON.stringify({ action, id: attempt.id, ...extra })
  });
  let cancellation;
  attempt.cancel = () => attempt.id ? cancellation ||= call('cancel').catch(() => {}) : undefined;
  accountSignIns.set(view, attempt);
  const sync = () => { if (visibleAccountSignIn() === attempt) renderAccountSignIn(); };
  let failureMessage = '';
  button.disabled = true;
  sync();
  document.querySelector('#chatGPTConnectionStatus').parentElement.scrollIntoView({ block: 'nearest' });
  try {
    const reply = await call('start', { providerId });
    attempt.id = reply.id;
    if (attempt.cancelled) return;
    if (reply.url) {
      const url = new URL(reply.url);
      if (url.origin !== origin || url.username || url.password || (path && url.pathname !== path)) throw new Error(`Invalid ${name} sign-in address.`);
      attempt.url = url.href;
      attempt.code = reply.code;
    }
    const account = `${providerId ? 'the same' : 'your'} ${name} account`;
    attempt.message = device
      ? `Authorize ${account} in the browser, then return here to finish connecting.`
      : `Choose ${account} and workspace in the browser, then return here.`;
    sync();
    if (attempt.url && visibleAccountSignIn() === attempt) {
      const link = document.querySelector('#chatGPTConsentLink');
      link.focus();
      if (browserTab && !browserTab.closed) {
        browserTab.location.replace(attempt.url);
        browserOpened = true;
      } else if (nativeDeviceFlow || window.hexigridDesktop) link.click();
    }
    let end = reply.expiresAt || Date.now() + 300_000;
    while (!attempt.cancelled && Date.now() < end) {
      await new Promise(resolve => setTimeout(resolve, device ? 3000 : 1500));
      if (attempt.cancelled || Date.now() >= end) break;
      // Android may suspend its WebView while the system browser displays consent.
      if ((nativeDeviceFlow || (service === 'chatgpt' && isStandaloneBrowser())) && document.hidden) continue;
      let result;
      try { result = await call('poll'); }
      catch (error) {
        if (!nativeDeviceFlow || error.code !== 'PROVIDER_NETWORK_INTERRUPTED') throw error;
        if (attempt.cancelled) break;
        attempt.message = `Waiting for the ${name} connection. Keep HexiGrid open to retry.`;
        sync();
        continue;
      }
      if (service === 'chatgpt' && result.retry) {
        const url = new URL(result.url);
        if (url.origin !== origin || url.username || url.password || url.pathname !== path) throw new Error('Invalid ChatGPT sign-in address.');
        attempt.id = result.id;
        attempt.url = url.href;
        end = result.expiresAt;
        attempt.message = 'OpenAI rejected the first sign-in code. Open ChatGPT sign-in again and choose the same account to finish.';
        sync();
        continue;
      }
      if (!result.provider) continue;
      try {
        if (await refresh() === false) throw new Error();
      } catch {
        notify(`${result.provider.name} connected. Reload this page to see the saved account.`, true);
        return;
      }
      const card = [...document.querySelectorAll('#providerList [data-provider-id]')].find(element => element.dataset.providerId === result.provider.id);
      if (card?.tagName === 'DETAILS') card.open = true;
      if (card && visibleAccountSignIn() === attempt) {
        const assign = card.querySelector('[data-provider-assign]');
        (assign || card.querySelector('summary'))?.focus();
      }
      if (service === 'chatgpt' && result.provider.lastError) notify(result.provider.lastError, true);
      else notify(`${result.provider.name} ${result.reconnected || providerId ? 'reconnected' : 'connected'}.`);
      return;
    }
    if (!attempt.cancelled) throw new Error(`${name} sign-in expired. Try again.`);
  } catch (error) {
    if (!attempt.cancelled) {
      failureMessage = error.message || `${name} sign-in failed. Try again.`;
      notify(failureMessage, true);
    }
  } finally {
    if (browserTab && !browserOpened && !browserTab.closed) browserTab.close();
    await attempt.cancel();
    if (failureMessage) accountSignIns.set(view, { message: failureMessage });
    else accountSignIns.delete(view);
    button.disabled = false;
    if (activeConnectionPage?.view === view) renderAccountSignIn();
  }
}

function updateProviderSubmitState() {
  const form = document.querySelector('#providerForm');
  const preset = document.querySelector('#providerPreset').value;
  const address = document.querySelector('#providerAddress').value;
  const key = document.querySelector('#providerKey').value;
  const submit = document.querySelector('#providerForm button[type="submit"]');
  submit.disabled = !providerPresets[preset] || !providerCredentialDestination() || !form.checkValidity()
    || (providerKeyRequired(address) && !String(key).trim());
}

function providerCredentialDestination() {
  try {
    const url = new URL(document.querySelector('#providerAddress').value.trim());
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.username || url.password || /[?#]/.test(url.href) || (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))) return '';
    const apiStyle = document.querySelector('#providerStyle').value || 'openai-chat';
    return `${url.href.replace(/\/$/, '')}\n${apiStyle}`;
  } catch { return ''; }
}

function checkProviderKeyDestination() {
  const field = document.querySelector('#providerKey');
  if (!field.value) { providerKeyDestination = ''; return true; }
  if (providerKeyDestination && providerKeyDestination === providerCredentialDestination()) return true;
  field.value = '';
  providerKeyDestination = '';
  return false;
}

function bindProviderKeyDestination() {
  providerKeyDestination = document.querySelector('#providerKey').value ? providerCredentialDestination() : '';
  updateProviderSubmitState();
}

function clearProviderOptions() {
  providerKeyDestination = '';
  for (const id of ['providerKey', 'providerModels', 'providerMaxInputTokens', 'providerMaxOutputTokens']) {
    document.querySelector(`#${id}`).value = '';
  }
  for (const id of ['providerImages', 'providerSpeech', 'providerRealtime']) {
    document.querySelector(`#${id}`).checked = false;
  }
}

function applyProviderPreset() {
  document.querySelector('#providerFeedback').textContent = '';
  const select = document.querySelector('#providerPreset');
  const preset = providerPresets[select.value];
  const mark = document.querySelector('#providerPresetMark');
  mark.hidden = !preset;
  const marks = window.HexiGridProviderMarks;
  mark.innerHTML = preset && marks ? marks.render(marks.forPreset(select.value), true) : '';
  if (!preset || appliedProviderPreset !== select.value) clearProviderOptions();
  if (!preset) {
    appliedProviderPreset = '';
    document.querySelector('#providerName').value = '';
    document.querySelector('#providerAddress').value = '';
    document.querySelector('#providerStyle').value = 'openai-chat';
    document.querySelector('#providerKeyLabel').firstChild.textContent = '2. API key (if required)';
    document.querySelector('#providerHint').textContent = 'Choose a service above. HexiGrid will show its setup steps before connecting.';
    document.querySelector('#providerHelpLinks').innerHTML = '';
    document.querySelector('#providerForm .advanced-settings').open = false;
    updateProviderSubmitState();
    return;
  }
  if (appliedProviderPreset !== select.value) {
    document.querySelector('#providerKey').value = '';
    providerKeyDestination = '';
    appliedProviderPreset = select.value;
    document.querySelector('#providerName').value = preset.name;
    document.querySelector('#providerAddress').value = preset.address;
    document.querySelector('#providerStyle').value = preset.style;
    document.querySelector('#providerForm .advanced-settings').open = !preset.address || /custom/.test(select.value);
  }
  if (!checkProviderKeyDestination()) document.querySelector('#providerFeedback').textContent = 'API destination changed. Paste a key for the current connection.';
  document.querySelector('#providerKeyLabel').firstChild.textContent = select.closest('label').hidden ? preset.key.replace(/^2\. /, '') : preset.key;
  document.querySelector('#providerHint').textContent = preset.hint;
  document.querySelector('#providerHelpLinks').innerHTML = `${preset.guide ? `<button type="button" class="text-button" data-action="open-guide-topic" data-guide="${preset.guide}">Simple steps</button>` : ''}${preset.official ? `<a href="${preset.official}" target="_blank" rel="noopener noreferrer">Official guide</a>` : ''}`;
  updateProviderSubmitState();
}

function availableConnectionModels(providerId) {
  const prefix = `provider:${providerId}:`;
  const models = availableModels().filter(model => model.id.startsWith(prefix) && modelAllowedByPreference(model));
  return [...new Map(models.map(model => [model.id, model])).values()];
}

async function assignConnectionModel(providerId) {
  const provider = state.data?.providers.find(item => item.id === providerId);
  const models = availableConnectionModels(providerId);
  if (!provider || !models.length) return notify('Connect this account and choose an available chat model first.', true);
  const candidates = () => (state.data?.agents || []).filter(item =>
    ['local-opencode', 'browser'].includes(item.transport) && !usesPairedAgentModel(item));
  const profiles = candidates().map(item => ({ value: item.id, label: agentListLabel(item) }));
  const createProfile = 'new-profile';
  profiles.push({ value: createProfile, label: 'Create an agent in HexiGrid' });
  const lowestRates = models.find(model => model.lowestCost);
  const answer = await window.hexigridModal({
    title: `Assign a model · ${providerConnectionLabel(provider)}`,
    accept: 'Continue',
    fields: [
      { label: 'Agent', options: profiles, required: true, placeholder: 'Choose an agent', value: profiles.length === 1 ? createProfile : '' },
      { label: 'Model', options: models.map(model => {
        const cost = modelCostLabel(model.modelMeta);
        return { value: model.id, label: `${model.modelMeta?.label || model.remoteModel || model.label}${cost ? ` · ${cost}` : ''}` };
      }),
        required: true, placeholder: 'Choose a model', value: lowestRates?.id || (models.length === 1 ? models[0].id : '') }
    ]
  });
  if (!answer) return;
  const [agentId, modelId] = answer;
  if ((agentId !== createProfile && !candidates().some(item => item.id === agentId)) ||
      !availableConnectionModels(providerId).some(model => model.id === modelId)) {
    notify('The agent or model has changed. Open Assign agent again.', true);
    return;
  }
  if (agentId === createProfile) return openAgentModal(null, { model: modelId });
  await assignAgentModel(agentId, modelId);
}

const textRateFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
function connectionModelList(provider, ready) {
  if (!provider.modelIds.length) return '<p class="form-note">No selectable models were reported for this workspace.</p>';
  const metadata = new Map((provider.modelMeta || []).map(model => [model.id, model]));
  const showRates = Boolean(serviceForStyle.get(provider.apiStyle)?.device && provider.hasKey && provider.modelIds.some(id => metadata.get(id)?.pricing));
  const showReference = provider.apiStyle === 'chatgpt-plan' && provider.hasKey && provider.modelIds.some(id => metadata.get(id)?.planCreditReference);
  const models = provider.modelIds.map(id => {
    const model = metadata.get(id);
    const routes = window.HexiGridCreationRoutes;
    if (routes?.mediaOnly(provider, id)) {
      const kind = routes.modelKind(provider, id);
      const note = kind === 'opencode' ? 'Free chat needs OpenCode CLI on a computer'
        : kind === 'speech' ? 'Generated voice' : kind === 'realtime' ? 'Realtime voice'
          : routes.route(provider,id,kind) ? 'Open Image generator' : 'Requires a supported API connection';
      return `<li><span>${escapeHtml(model?.label || id)}</span><small>${kind} · ${note}</small></li>`;
    }
    const price = showRates && model?.pricing;
    const reference = showReference && model?.planCreditReference;
    const cost = price || reference ? modelCostLabel(model) : '';
    return `<li><span>${escapeHtml(model?.label || id)}${cost ? ` · ${cost}` : ''}</span>${
      price ? `<small>${textRateFormat.format(price.inputUsdPerMillion)} input · ${textRateFormat.format(price.outputUsdPerMillion)} output</small>`
        : reference ? `<small>${reference.input} input · ${reference.output} output credits per million tokens</small>` : ''}</li>`;
  }).join('');
  const catalogLabel = ready ? 'available' : 'saved';
  return `<details class="connection-model-list"><summary>${provider.modelIds.length} ${catalogLabel} models</summary>
    ${showRates ? '<p class="form-note">Published API rates per million standard text tokens</p>' : ''}
    ${showReference ? '<p class="form-note"><a href="https://learn.chatgpt.com/docs/pricing#token-rates" target="_blank" rel="noopener noreferrer">Codex Standard credit reference</a>. Ratios compare equal input and output to the lowest reference rate. Actual workspace usage can vary.</p>' : ''}
    <ul>${models}</ul></details>`;
}

// Keep the live input in place during background refreshes. Only rendered
// markup is compared here. An entered API key never leaves its input.
const savedProviderMarkup = new WeakMap();
function clearSavedProviderEditors() {
  const list = document.querySelector('#providerList');
  if (!list) return;
  savedProviderMarkup.delete(list);
  for (const field of list.querySelectorAll('[data-provider-key-input]')) field.value = '';
  for (const editor of list.querySelectorAll('[data-provider-editor]')) editor.classList.add('hidden');
  for (const button of list.querySelectorAll('[data-provider-key]')) button.setAttribute('aria-expanded', 'false');
}

function renderProviders() {
  renderConnectionDirectory();
  document.querySelector('#savedConnections').hidden = Boolean(activeConnectionPage?.privatePairing);
  const accountStyle = accountConnectionStyles[activeConnectionPage?.view];
  const isAccountMethod = activeProviderKind === 'account';
  const saved = (activeConnectionPage?.harness === 'opencode' && activeProviderKind === 'harness' ? [] : state.data?.providers || []).filter(provider => !activeConnectionPage ||
    provider.id === activeConnectionPage.providerId || (connectionPageForProvider(provider) === activeConnectionPage.view &&
      (!accountStyle || (isAccountMethod ? provider.apiStyle === accountStyle : activeProviderKind === 'api' && (!accountSignInAvailable || provider.apiStyle !== accountStyle)))));
  const open = new Set([...document.querySelectorAll('#providerList details[data-provider-summary][open]')].map(detail => detail.dataset.providerSummary));
  const accountModels = availableModels().filter(model => model.providerId);
  const modelsByProvider = new Map();
  for (const model of accountModels) {
    if (!modelsByProvider.has(model.providerId)) modelsByProvider.set(model.providerId, []);
    modelsByProvider.get(model.providerId).push(model);
  }
  const chatGPTGroup = provider => provider.apiStyle === 'chatgpt-plan' && provider.name.includes('@') ? provider.name.toLowerCase() : '';
  const chatGPTGroups = new Map();
  for (const provider of saved) {
    const key = chatGPTGroup(provider);
    if (!key) continue;
    if (!chatGPTGroups.has(key)) chatGPTGroups.set(key, []);
    chatGPTGroups.get(key).push(provider);
  }
  const providers = saved.map((p) => {
    if (p.retired) {
      const id = escapeHtml(p.id);
      return `<article class="saved-provider" data-provider-id="${id}" tabindex="-1"><header><strong>${escapeHtml(p.name)}</strong><span class="tag connection-state">Unavailable</span></header>
        <p>This app connection is no longer supported. Pair the agent through a signed Link or choose another model.</p>
        <div class="provider-actions"><button type="button" class="secondary-button" data-provider-pair="muse">Pair Muse</button><button type="button" class="secondary-button" data-provider-pair="ilands">Pair iLands</button><button type="button" class="ghost-button" data-provider-remove="${id}">Disconnect</button></div></article>`;
    }
    const account = serviceForStyle.get(p.apiStyle);
    const models = modelsByProvider.get(p.id) || [];
    const missingKey = providerNeedsKey(p);
    const diagnostic = window.HexiGridConnections.provider(p, {
      account: Boolean(account), models, allowed: modelAllowedByPreference,
      needsKey: missingKey
    });
    const ready = diagnostic.kind === 'ready';
    const badge = `<span class="tag connection-state" data-state="${diagnostic.kind}">${escapeHtml(diagnostic.label)}</span>`;
    const guidance = diagnostic.detail ? `<p class="form-note">${escapeHtml(diagnostic.detail)}</p>` : '';
    const assign = ready
      ? `<button type="button" class="secondary-button" data-provider-assign="${escapeHtml(p.id)}">Assign agent</button>`
      : diagnostic.action === 'models' ? '<button type="button" class="secondary-button" data-view-target="models">Review model settings</button>' : '';
    if (account) {
      const openAI = account.id === 'chatgpt';
      const { name: plan, reportedAt, manual } = chatGPTAccountPlan(p);
      const group = chatGPTGroups.get(chatGPTGroup(p));
      const planLabel = plan.replace(/[-_]/g, ' ').replace(/^./, letter => letter.toUpperCase());
      const samePlan = group?.some(other => other.id !== p.id && chatGPTAccountPlan(other).name === plan);
      const prefix = `provider:${p.id}:`;
      const assigned = (state.data.agents || []).filter(agent => agent.model?.startsWith(prefix));
      let workspaceLabel = providerConnectionLabel(p);
      if (openAI && group?.length > 1) {
        const byAgent = assigned.length ? agentListLabel(assigned[0]) + (assigned.length > 1 ? ` +${assigned.length - 1}` : '')
          : `Unassigned · ${p.id.slice(-8)}`;
        workspaceLabel = planLabel && !samePlan ? planLabel : [planLabel, byAgent].filter(Boolean).join(' · ');
      }
      const planTime = reportedAt === null ? null : new Date(reportedAt);
      const planDetail = plan ? `<div><dt>${planTime ? 'Last reported plan' : manual ? 'Plan you selected' : 'Plan at sign-in'}</dt><dd>${escapeHtml(plan.replace(/[-_]/g, ' '))}${planTime ? ` · <time datetime="${planTime.toISOString()}">${escapeHtml(planTime.toLocaleString())}</time>` : ''}</dd></div>` : '';
      const workspaceBound = Boolean(p.chatGPTWorkspaceRef || p.chatGPTWorkspaceKey ||
        /^provider-chatgpt-(?:registration-)?[a-f0-9]{32}$/.test(p.id) || /^[^\s@]+@[^\s@]+$/.test(p.name));
      const supportedHere = activeConnectionPage?.view === account.view ? accountSignInAvailable
        : openAI ? canReconnectChatGPT() : account.id === 'grok' && canConnectGrok();
      const reconnect = supportedHere && (!openAI || p.hasKey || workspaceBound);
      const usage = (state.data.usage || []).filter(row => row.model?.startsWith(prefix) && !row.unconfirmed);
      const tokens = usage.reduce((sum, row) => sum + (row.inputTokens || 0) + (row.outputTokens || 0), 0);
      const id = escapeHtml(p.id);
      const planPicker = openAI && (!plan || manual) && canReconnectChatGPT() ? `<label>Plan label <small>Changes the account label. Model access follows the workspace you authorized.</small><select data-chatgpt-plan-label="${id}"><option value="">Detect automatically</option>${Object.entries(window.HexiGridModelCostPolicy.chatGPTPlanLabels).map(([key, label]) => `<option value="${key}"${p.chatGPTPlanLabel === key ? ' selected' : ''}>${label}</option>`).join('')}</select></label>` : '';
      return `<details class="saved-provider connection-account" data-provider-id="${id}" data-provider-summary="${id}" ${open.has(p.id) ? 'open' : ''}>
        <summary><span class="saved-provider-identity">${window.HexiGridProviderMarks.render(window.HexiGridProviderMarks.forProvider(p), true)}<strong>${escapeHtml(workspaceLabel)}</strong></span>${badge}</summary>
        ${!supportedHere && diagnostic.action === 'signin' ? '<p class="form-note">This saved account needs sign-in on a supported device. Your model selection is unchanged.</p>' : guidance}
        <dl class="connection-account-details"><div><dt>Connection</dt><dd>${account.name} OAuth</dd></div>${planDetail}<div><dt>Used in HexiGrid</dt><dd>${usage.length.toLocaleString()} requests · ${tokens.toLocaleString()} tokens${usage.some(row => row.estimated) ? ' · includes estimates' : ''}</dd></div><div><dt>Assigned agents</dt><dd>${assigned.length ? assigned.map(agent => `<button type="button" class="text-button" data-action="edit-agent" data-agent-id="${escapeHtml(agent.id)}">${escapeHtml(agent.name)}</button>`).join(' ') : 'None'}</dd></div></dl>
        ${connectionModelList(p, ready)}
        ${planPicker}
        ${p.lastError ? `<p class="error-message">${escapeHtml(p.lastError)}</p>` : ''}
        <div class="provider-actions">${reconnect ? `<button type="button" class="secondary-button" data-${account.id}-reconnect="${id}">${diagnostic.action === 'signin' ? 'Sign in again' : openAI || p.hasKey ? 'Reconnect' : 'Connect on this device'}</button>` : ''}${assign}${p.hasKey ? `<button class="secondary-button" data-provider-test="${id}">${openAI ? 'Refresh account' : 'Refresh models'}</button>` : ''}${openAI ? '<a class="secondary-button" href="https://chatgpt.com/#settings/Usage" target="_blank" rel="noopener noreferrer">Manage usage</a>' : ''}${p.hasKey ? `<button class="ghost-button" data-provider-remove="${id}">Disconnect on this device</button>` : ''}${openAI && canReconnectChatGPT() ? `<button class="ghost-button" data-provider-forget="${id}">Remove connection</button>` : ''}</div></details>`;
    }
    const kinds = new Set(p.capabilities || ['chat']);
    const routes = window.HexiGridCreationRoutes;
    if (routes && p.baseUrl === 'https://api.x.ai/v1') {
      kinds.delete('image');
      const ids = p.modelIds || [];
      if (ids.length && ids.every(id => routes.mediaOnly(p,id))) kinds.delete('chat');
      for (const id of ids) {
        const kind = routes.kindFor(id);
        if (kind && routes.route(p,id,kind)) kinds.add(kind);
      }
    }
    const browser = p.kind === 'browser-webllm';
    const direct = p.kind === 'browser-cloud';
    const device = window.HexiGridAndroidProviderHttp ? 'this device' : 'this browser';
    const label = browser ? 'This browser' : direct ? 'Direct from ' + device : p.local ? 'This computer' : 'Cloud API';
    const address = p.invalid ? 'Connection details are unavailable. Set up this service again to reconnect.' : browser ? 'Runs locally in this browser' : p.baseUrl;
    const refresh = p.requiresLocalApproval && missingKey ? '' : `<button class="secondary-button" data-provider-test="${p.id}">Refresh models</button>`;
    const actions = p.invalid ? '' : browser ? `<button class="secondary-button" data-provider-test="${p.id}">Check browser</button>` : `${refresh}<button class="secondary-button" data-provider-key="${p.id}" aria-expanded="false" ${(isHostBrowser() || direct || isStandaloneBrowser()) ? '' : 'disabled'}>${missingKey ? 'Add key' : 'Change key'}</button>`;
    const limits = p.invalid || browser ? '' : `<details class="advanced-settings provider-limits-editor"><summary>Edit token limits</summary><form class="stack-form" data-provider-limits-form="${p.id}" aria-label="Edit token limits for ${escapeHtml(p.name)}"><label>Estimated input-context token limit <small id="provider-input-limit-help-${p.id}">Uses the existing four-characters-per-token estimate; image prompts are rejected while set. Leave blank and save to clear.</small><input aria-describedby="provider-input-limit-help-${p.id}" type="number" min="1" max="1000000" step="1" inputmode="numeric" placeholder="No limit" value="${p.maxInputTokens ?? ''}" data-provider-max-input="${p.id}"></label><label>Output-token limit <small id="provider-output-limit-help-${p.id}">Caps reply output, not context size or account cost. Leave blank and save to clear.</small><input aria-describedby="provider-output-limit-help-${p.id}" type="number" min="1" max="32768" step="1" inputmode="numeric" placeholder="Provider default" value="${p.maxOutputTokens ?? ''}" data-provider-max-output="${p.id}"></label><button type="submit" class="primary-button" data-provider-limits-save="${p.id}">Save limits</button></form></details>`;
    const detail = p.requiresLocalApproval ? `<small>${missingKey ? 'Synced from your workspace. Add an API key to connect on this device.' : 'Synced from your workspace. Refresh models to connect on this device.'}</small>` : direct ? `<small>Requests go directly from ${device} to the connected service.</small>` : browser ? '<small>Model files stay in this browser’s private storage.</small>' : '';
    return `<article class="saved-provider" data-provider-id="${escapeHtml(p.id)}" tabindex="-1"><header><div class="saved-provider-identity">${window.HexiGridProviderMarks.render(window.HexiGridProviderMarks.forProvider(p), true)}<strong>${escapeHtml(p.name)}</strong></div>${badge}</header><p>${escapeHtml(label)} · <span class="provider-address">${escapeHtml(address)}</span></p>${p.invalid || p.requiresLocalApproval ? '' : guidance}<small>${p.invalid ? 'Unavailable' : `${p.modelIds.length} model${p.modelIds.length===1?'':'s'} · ${Array.from(kinds,capabilityLabel).join(' + ') || 'No available models'} · ${missingKey ? 'API key required for chat' : browser ? 'No API key needed' : p.hasKey ? 'Key protected' : 'No key needed'}`}</small>${detail}${p.lastError?`<p class="error-message">${escapeHtml(p.lastError)}</p>`:''}<div class="provider-actions">${assign}${actions}<button class="ghost-button" data-provider-remove="${p.id}">Disconnect</button></div>${limits}${p.invalid ? '' : `<div class="provider-key-editor hidden" data-provider-editor="${p.id}"><label>New API key<input type="password" autocomplete="off" data-provider-key-input="${p.id}"></label><button class="primary-button" data-provider-key-save="${p.id}">Save new key</button></div>`}</article>`;
  });
  const rows = new Map(saved.map((provider, index) => [provider.id, providers[index]]));
  const list = document.querySelector('#providerList');
  const markup = saved.map(provider => {
    const group = chatGPTGroups.get(chatGPTGroup(provider));
    if (!group || group.length < 2) return rows.get(provider.id);
    if (group[0] !== provider) return '';
    return `<section class="chatgpt-account-group"><h4>${escapeHtml(provider.name)}</h4>${group.map(item => rows.get(item.id)).join('')}</section>`;
  }).join('');
  const editing = list.querySelector('[data-provider-editor]:not(.hidden), .provider-limits-editor[open]');
  if (!editing || savedProviderMarkup.get(list) !== markup) {
    list.innerHTML = markup;
    savedProviderMarkup.set(list, markup);
  }
  const platformLinks = document.querySelector('#platformLinkList');
  if (platformLinks) {
    const platform = activeConnectionPage?.privatePairing;
    const pairedIds = new Set((state.data?.agentLinks || []).filter(link => {
      const framework = link.identity?.framework?.trim().toLowerCase();
      return (framework === platform || (platform === 'muse' && framework === 'meta ai')) &&
        (link.authorizationStatus || link.status) === 'connected';
    }).map(link => link.agentId));
    const paired = (state.data?.agents || []).filter(agent => pairedIds.has(agent.id));
    if (platform === 'dot' && paired.length) {
      platformLinks.innerHTML = paired.map(item => {
        const link = state.data.agentLinks.find(l => l.agentId === item.id && l.identity?.framework?.toLowerCase() === 'dot' &&
          (l.authorizationStatus || l.status) === 'connected' && l.purpose !== 'profile-return');
        if (!link) return '';
        return `<article class="runner-profile"><div class="connection-line continuity-line"><strong>${escapeHtml(agentListLabel(item))}</strong>
          <span class="status-badge">${link.dotRelay ? (link.lastHeartbeatAt && link.heartbeat?.state === 'online' ? 'LINK ACTIVE' : 'PAIRED') : link.heartbeat?.state === 'online' ? 'CONNECTED' : 'PAIRED'}</span></div>
          ${link.dotRelay ? `<p class="microcopy">${escapeHtml(window.hexigridDotMail?.dotSetupProgress(link) || '')}</p>` : ''}
          <div class="provider-actions">${link.capabilities?.includes('messages') && (!link.dotRelay || link.lastHeartbeatAt) ? `<button type="button" class="secondary-button" data-action="message-agent-individually" data-agent-id="${escapeHtml(item.id)}">Message Dot</button>` : ''}
          <button type="button" class="secondary-button" data-action="edit-agent" data-agent-section="connection" data-agent-id="${escapeHtml(item.id)}">Automatic replies</button>
          <button type="button" class="secondary-button" data-link-resume="${escapeHtml(link.id)}">Copy reconnect instructions</button></div></article>`;
      }).join('');
    } else platformLinks.innerHTML = paired.map(agent => `<button type="button" class="text-button" data-action="edit-agent" data-agent-id="${escapeHtml(agent.id)}">${escapeHtml(agent.name)}</button>`).join(' ') || '<p class="empty-state">No paired agents yet.</p>';
  }
  if (typeof renderHarnesses === 'function') renderHarnesses();
  const routing = document.querySelector('#codexRoutingIssue');
  if (routing) {
    const tool = state.data?.harnesses?.find(item => item.id === 'codex');
    const issue = window.HexiGridConnections.tool(tool, state.data?.modelCatalog || [], modelAllowedByPreference);
    routing.hidden = issue.kind === 'ready';
    routing.innerHTML = routing.hidden ? '' : `Codex CLI · ${escapeHtml(issue.detail)} ${window.HexiGridConnections.recoveryButton(issue)}`;
  }
  document.querySelector('#providerListEmpty').hidden = !state.data ||
    Boolean(saved.length || ((!accountStyle || activeProviderKind === 'harness') && !document.querySelector('#harnessList').hidden));
  renderAccountSignIn();
}

const connectionDirectoryReady = import('/workspace-navigation.mjs').then(({ connectionProviderGroups }) => {
  connectionGroups = connectionProviderGroups;
  const items = [...connectionGroups.flatMap(group => group.views).filter(item => item.view.startsWith('connect-')), customConnection];
  connectionPages = new Map(items.map(item => [item.view, item]));
  items.forEach(item => addConnectionPage(item.view, item.label));
  codexRoot.classList.remove('view', 'workspace-view');
  const pool = document.createElement('details');
  pool.className = 'panel connection-extra connection-pool';
  pool.hidden = !providerMethodAvailable('harness');
  pool.innerHTML = '<summary>Codex CLI account pool</summary>';
  pool.append(codexRoot);
  document.querySelector('#view-connect-openai').append(pool);
  pool.addEventListener('toggle', () => { if (pool.open && !pool.hidden) void refreshModelPool(); });
  renderConnectionDirectory();
});
window.addEventListener('hexigrid:view-change', ({ detail }) => {
  if (detail.view !== detail.previousView) clearSavedProviderEditors();
  showConnectionPage(detail.view, detail.openCodexPool, detail.connectionKind);
});

document.querySelector('#providerPreset').addEventListener('change', applyProviderPreset);
document.querySelector('#providerKey').addEventListener('input', bindProviderKeyDestination);
document.addEventListener('click', (event) => {
  const chatGPT = event.target.closest('[data-chatgpt-connect],[data-chatgpt-reconnect]');
  if (chatGPT) {
    void startAccountConnection(chatGPT, 'chatgpt', chatGPT.dataset.chatgptReconnect);
    return;
  }
  const grok = event.target.closest('[data-grok-connect],[data-grok-reconnect]');
  if (grok) {
    void startAccountConnection(grok, 'grok', grok.dataset.grokReconnect);
    return;
  }
  const huggingFace = event.target.closest('[data-huggingface-connect],[data-huggingface-reconnect]');
  if (huggingFace) {
    void startAccountConnection(huggingFace, 'huggingface', huggingFace.dataset.huggingfaceReconnect);
    return;
  }
  if (event.target.closest('[data-chatgpt-cancel]')) {
    cancelVisibleAccountSignIn();
    return;
  }
});
document.querySelector('#providerName').addEventListener('input', updateProviderSubmitState);
function providerDestinationChanged() {
  const retained = checkProviderKeyDestination();
  document.querySelector('#providerFeedback').textContent = retained ? '' : 'API destination changed. Paste a key for the current connection.';
  updateProviderSubmitState();
}
document.querySelector('#providerAddress').addEventListener('input', providerDestinationChanged);
document.querySelector('#providerStyle').addEventListener('change', providerDestinationChanged);
document.querySelector('#onDeviceModel').addEventListener('change', (event) => { onDeviceCatalog.selected = event.target.value; void refreshOnDeviceCache(); });
document.querySelector('#onDeviceModelSearch').addEventListener('input', () => renderOnDeviceCatalog());
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-connection-kind]');
  if (!button) return;
  setConnectionKind(button.dataset.connectionKind);
  renderProviders();
});
// Manual activation: arrows move focus without scanning tools or replacing a draft.
// Enter/Space uses the button's native click and activates the chosen connection.
document.addEventListener('keydown', (event) => {
  const button = event.target.closest('[data-connection-kind]');
  if (!button || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const tabs = [...document.querySelectorAll('[data-connection-kind]:not(.hidden)')];
  const index = tabs.indexOf(button);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
    : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  event.preventDefault();
  tabs.forEach(tab => { tab.tabIndex = tab === tabs[next] ? 0 : -1; });
  tabs[next].focus();
});

document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-on-device-refresh],[data-on-device-add],[data-on-device-clear],[data-on-device-cancel],[data-on-device-retry]');
  if (!button) return;
  if (button.dataset.onDeviceRefresh !== undefined) refreshOnDeviceCatalog();
  if (button.dataset.onDeviceAdd !== undefined) addOnDeviceConnection();
  if (button.dataset.onDeviceClear !== undefined) clearOnDeviceDownload();
  if (button.dataset.onDeviceCancel !== undefined) window.HexiGridOnDevice?.cancelLoad();
  if (button.dataset.onDeviceRetry !== undefined && lastOnDeviceAttempt) {
    if (onDeviceSetupModelId === lastOnDeviceAttempt) void addOnDeviceConnection(lastOnDeviceAttempt);
    else window.HexiGridOnDevice?.retryLoad(lastOnDeviceAttempt).catch((error) => { document.querySelector('#onDeviceFeedback').textContent = error.message; });
  }
});
setConnectionKind(isHostBrowser() && !isStandaloneBrowser() ? 'harness' : 'api');

async function switchToStandaloneBrowser() {
  const status = await window.HexiGridBrowserVault.status();
  if (!status.configured) {
    const answer = await window.hexigridModal({
      title: 'Protect this browser',
      message: 'This phone or browser will work independently. Your passcode makes the encryption key for local agents, chats, and provider keys. There is no recovery backdoor.',
      accept: 'Create browser vault',
      fields: [
        { label: 'New browser passcode (10+ characters)', type: 'password', required: true },
        { label: 'Type it again', type: 'password', required: true }
      ]
    });
    if (!answer) return false;
    if (answer[0] !== answer[1]) throw new Error('The two browser passcodes do not match.');
    await window.HexiGridStandalone.request('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: answer[0] }) });
  } else if (!status.unlocked) {
    const answer = await window.hexigridModal({ title: 'Unlock this browser', message: 'Enter the passcode that protects this browser’s local HexiGrid data.', accept: 'Unlock', fields: [{ label: 'Browser passcode', type: 'password', required: true }] });
    if (!answer) return false;
    await window.HexiGridStandalone.request('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: answer[0] }) });
  } else window.HexiGridStandalone.activate();
  await refresh();
  return true;
}

let providerFormSaving = false;
document.querySelector('#providerForm').addEventListener('submit',async(event)=>{
  event.preventDefault();
  if (providerFormSaving) return;
  if (!providerPresets[document.querySelector('#providerPreset').value]) {
    document.querySelector('#providerFeedback').textContent = 'Choose a service before connecting.';
    return;
  }
  providerFormSaving = true;
  const controls = [...document.querySelector('#providerForm').querySelectorAll('input,select,textarea,button'), ...document.querySelectorAll('[data-connection-kind]')];
  const disabledBefore = controls.map(control => control.disabled);
  controls.forEach(control => { control.disabled = true; });
  const feedback=document.querySelector('#providerFeedback'); feedback.textContent='Checking the connection and finding models…';
  try {
    if (!checkProviderKeyDestination()) throw new Error('API destination changed. Paste a key for the current connection.');
    const destination = providerCredentialDestination();
    if (!destination) throw new Error('Enter a valid provider API address before connecting.');
    const [baseUrl, apiStyle] = destination.split('\n');
    const outputLimit = document.querySelector('#providerMaxOutputTokens').value;
    const inputLimit = document.querySelector('#providerMaxInputTokens').value;
    const providerConfig = {name:document.querySelector('#providerName').value,baseUrl,apiStyle,...(outputLimit === '' ? {} : {maxOutputTokens:Number(outputLimit)}),...(inputLimit === '' ? {} : {maxInputTokens:Number(inputLimit)}),models:document.querySelector('#providerModels').value,capabilities:['chat',...(document.querySelector('#providerImages').checked?['image']:[]),...(document.querySelector('#providerSpeech')?.checked?['speech']:[]),...(document.querySelector('#providerRealtime')?.checked?['realtime']:[])],apiKey:document.querySelector('#providerKey').value};
    if (providerKeyRequired(providerConfig.baseUrl) && !providerConfig.apiKey.trim()) throw new Error('Paste this service’s API key before connecting. Its public model list does not verify chat access.');
    if (!isHostBrowser() && !isStandaloneBrowser() && !(await switchToStandaloneBrowser())) {
      feedback.textContent = 'Connection setup canceled. You can reconnect when ready.';
      return;
    }
    if (destination !== providerCredentialDestination() || providerConfig.apiKey !== document.querySelector('#providerKey').value) {
      checkProviderKeyDestination();
      throw new Error('The connection draft changed during setup. Review the address and key, then connect again.');
    }
    const result = await api('/api/providers', { method: 'POST', redirect: 'error', body: JSON.stringify(providerConfig) });
    clearProviderOptions();
    const count = result.provider.modelIds.length;
    const saved = `Added ${result.directBrowser ? 'to this browser' : 'to this computer'} with ${count} model${count === 1 ? '' : 's'}.`;
    const refreshed = await refresh().catch(() => false);
    feedback.textContent = refreshed === false
      ? `${saved} The connection list could not refresh. Reload this page to see the saved connection.`
      : window.HexiGridCreationRoutes?.isOpenCodeApi(result.provider)
        ? `${saved} Choose a model in your agent’s profile. Zen API requests can cost money.`
        : `${saved} Send a message to verify chat access.`;
    if (refreshed !== false && activeConnectionPage && result.provider.id) {
      const page = connectionPages.get(savedProviderView(result.provider));
      if (page && page.view !== activeConnectionPage.view) {
        const open = document.createElement('button');
        open.type = 'button';
        open.className = 'secondary-button';
        open.textContent = `View connection in ${page.label}`;
        open.onclick = () => openSavedProviderConnection(result.provider);
        feedback.append(' ', open);
      }
    }
  } catch(error){feedback.textContent=error.message;} finally {
    controls.forEach((control, index) => { control.disabled = disabledBefore[index]; });
    providerFormSaving = false;
    updateProviderSubmitState();
  }
});

async function refreshSavedProvider(id) {
  const provider = state.data.providers.find(item => item.id === id);
  try {
    const result = await api(`/api/providers/${id}/test`, { method: 'POST' });
    if (result.provider?.id === id) {
      if (provider && state.data?.providers?.find(item => item.id === id) === provider) {
        Object.assign(provider, result.provider);
        renderAll({ preserveCommunication: true });
      }
    } else {
      await refresh();
    }
    notify(result.message);
  } catch (error) {
    const check = error.body?.provider;
    if (provider && check?.id === id && state.data?.providers?.find(item => item.id === id) === provider) {
      provider.lastError = check.lastError;
      provider.lastCheckedAt = check.lastCheckedAt;
      renderProviders();
      renderAgents();
    }
    throw error;
  }
}

async function saveChatGPTPlanLabel(event) {
  const select = event.target.closest('[data-chatgpt-plan-label]');
  if (!select) return;
  const id = select.dataset.chatgptPlanLabel;
  const provider = state.data?.providers?.find(item => item.id === id);
  if (!provider) return;
  select.disabled = true;
  try {
    const result = await api(`/api/providers/${encodeURIComponent(id)}/plan`, { method: 'PATCH', body: JSON.stringify({ plan: select.value }) });
    if (state.data?.providers?.includes(provider)) {
      Object.assign(provider, result.provider);
      renderAll({ preserveCommunication: true });
    }
  } catch (error) {
    select.value = provider.chatGPTPlanLabel || '';
    notify(error.message, true);
  } finally { select.disabled = false; }
}

const providerActionsPending = new Set();
document.addEventListener('click',async(event)=>{
  const button=event.target.closest('[data-provider-assign],[data-provider-test],[data-provider-remove],[data-provider-forget],[data-provider-key],[data-provider-key-save],[data-provider-limits-save]'); if(!button || button.disabled)return;
  if (button.dataset.providerAssign) {
    button.disabled = true;
    try { await assignConnectionModel(button.dataset.providerAssign); }
    catch (error) { notify(error.message, true); }
    finally { button.disabled = false; }
    return;
  }
  const id=button.dataset.providerTest||button.dataset.providerRemove||button.dataset.providerForget||button.dataset.providerKey||button.dataset.providerKeySave||button.dataset.providerLimitsSave;
  if(button.dataset.providerLimitsSave) event.preventDefault();
  if (button.dataset.providerKey) {
    const editor = button.closest('.saved-provider')?.querySelector('[data-provider-editor]');
    if (!editor) return;
    const expanded = !editor.classList.toggle('hidden');
    button.setAttribute('aria-expanded', String(expanded));
    const field = editor.querySelector('input');
    if (expanded) {
      field.focus({ preventScroll: true });
      editor.scrollIntoView({ block: window.matchMedia('(max-width: 900px)').matches ? 'start' : 'center' });
    } else field.value = '';
    return;
  }
  if (providerActionsPending.has(id)) return;
  providerActionsPending.add(id);
  button.disabled=true;
  try {
    if(button.dataset.providerLimitsSave){const form=document.querySelector(`[data-provider-limits-form="${id}"]`);if(!form?.reportValidity())return;const limits=window.HexiGridProviderLimits||await import('/provider-limits.mjs');const request=limits.createProviderLimitRequest(id,{maxInputTokens:form.querySelector('[data-provider-max-input]').value===''?null:Number(form.querySelector('[data-provider-max-input]').value),maxOutputTokens:form.querySelector('[data-provider-max-output]').value===''?null:Number(form.querySelector('[data-provider-max-output]').value)});const result=await api(request.path,{method:request.method,body:request.body});state.data.providers=(state.data.providers||[]).map(provider=>provider.id===id?result.provider:provider);renderProviders();notify('Provider token limits updated.');}
    else if (button.dataset.providerTest) { await refreshSavedProvider(id); }
    else if (button.dataset.providerForget) {
      const provider = state.data.providers.find(item => item.id === id);
      if (!provider) return;
      if (!await userConfirm(`Remove ${providerConnectionLabel(provider)}?`,
        'This removes the saved connection. Agent profiles and chats stay. Agents using this connection will need another model.', 'Remove connection', true)) return;
      const result = await api(`/api/providers/${id}/remove`, { method: 'DELETE' });
      state.data.providers = state.data.providers.filter(item => item.id !== id);
      if (Object.hasOwn(result, 'defaultModel')) state.data.settings.model = result.defaultModel;
      renderAll({ preserveCommunication: true });
      notify('ChatGPT connection removed. Agent profiles and chats were kept.');
    }
    else if(button.dataset.providerRemove){
      const prefix = `provider:${id}:`;
      const affected = (state.data?.agents || []).filter(agent => String(agent.model || '').startsWith(prefix)).length;
      const defaultAffected = String(state.data?.settings?.model || '').startsWith(prefix);
      const currentProvider = state.data.providers.find(provider => provider.id === id);
      if (!currentProvider) return;
      const apiStyle = currentProvider.apiStyle;
      const oauth = serviceForStyle.has(apiStyle);
      const detail = oauth ? 'The account authorization will be removed from this device. The account and its agent assignments stay saved.' : `${currentProvider.kind === 'browser-webllm' ? 'This removes the local model connection. Downloads are managed separately.' : 'Its protected API key will be removed from this device.'} ${affected ? `${affected} agent profile${affected === 1 ? '' : 's'} will be kept and need a new model. ` : ''}${defaultAffected ? 'The workspace default will change to an available model.' : ''}`;
      if(!await userConfirm(`Disconnect ${providerConnectionLabel(currentProvider)}?`,detail,'Disconnect',true))return;
      const result = await api(`/api/providers/${id}`,{method:'DELETE'});
      // Sync can replace the provider objects while the confirmation is open.
      const index = state.data?.providers?.findIndex(item => item.id === id) ?? -1;
      if (index !== -1) {
        if (result.provider?.id === id) state.data.providers[index] = result.provider;
        else state.data.providers.splice(index, 1);
        if (Object.hasOwn(result, 'defaultModel') && state.data.settings.model?.startsWith(prefix)) state.data.settings.model = result.defaultModel;
      }
      if (state.data) {
        renderAll({ preserveCommunication: true });
        if (button.isConnected && button.closest('#providerList')) renderProviders();
      }
      if (oauth && result.remoteRevoked === false) notify('Disconnected on this device. You can revoke its authorization in the provider’s account settings.', true);
      else notify(oauth ? 'Account disconnected on this device. Agent profiles and chats were kept.' : 'Service disconnected. Agent profiles and chats were kept.');
    }
    else {
      const field = button.closest('[data-provider-editor]')?.querySelector('[data-provider-key-input]');
      if (!field?.value) return notify('Paste the new key first.', true);
      await api(`/api/providers/${id}/key`, { method:'PUT', redirect:'error', body:JSON.stringify({ apiKey:field.value }) });
      field.value = '';
      if (field.isConnected) {
        field.closest('[data-provider-editor]').classList.add('hidden');
        field.closest('.saved-provider').querySelector('[data-provider-key]').setAttribute('aria-expanded', 'false');
      }
      await refresh();
      notify('Protected API key updated.');
    }
  }catch(error){notify(error.message,true);}finally{providerActionsPending.delete(id);button.disabled=false;}
});

function codexPlanGroup(account, workspace = codexSelectedWorkspace(account)) {
  // A saved pool plan is only a last-known value while a live check is pending
  // or unavailable; do not sort it as a current subscription.
  if (typeof account !== 'string' && account?.workspaceInfo && account.workspaceInfo.status !== 'checked') return 'other';
  const plan = typeof account === 'string' ? account : workspace ? codexWorkspacePlan(workspace) : codexCurrentPlan(account);
  const liveChecked = typeof account !== 'string' && account?.workspaceInfo?.status === 'checked';
  const seat = typeof account === 'string' || liveChecked ? '' : account?.seatType;
  const name = String(plan || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const seatName = String(seat || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
  if (/enterprise/.test(seatName) || /(?:^|_)enterprise(?:_|$)/.test(name)) return 'enterprise';
  if (/business|team/.test(seatName) || /business|team/.test(name)) return 'business';
  if (/education|(?:^|_)edu(?:_|$)|k12/.test(seatName) || /education|(?:^|_)edu(?:_|$)|k12/.test(name)) return 'education';
  if (/^(?:chatgpt_)?pro(?:lite|_lite)?(?:_|$)/.test(name)) return 'pro';
  if (/plus/.test(name)) return 'plus';
  if (/^(?:chatgpt_)?go$/.test(name)) return 'go';
  if (/guest/.test(name)) return 'guest';
  if (/free_workspace/.test(name)) return 'free_workspace';
  if (/free/.test(name)) return 'free';
  return ['plus', 'go', 'free', 'free_workspace', 'guest'].includes(name) ? name : 'other';
}

function codexSelectedWorkspace(account) {
  return account?.workspaceInfo?.status === 'checked' ? account.workspaceInfo.workspaces.find(workspace => workspace.selected) : null;
}

function codexWorkspaceAssignedAgents(account, workspace) {
  if (!account?.id || !workspace?.reference) return [];
  return (state.data?.agents || []).filter(agent => {
    if (agent.codexPoolAccountId !== account.id) return false;
    const assignedWorkspace = agent.codexPoolWorkspaceRef || '';
    return assignedWorkspace === workspace.reference || (workspace.selected && !assignedWorkspace);
  });
}

function codexWorkspacePlan(workspace) {
  const membership = String(workspace?.plan || '').trim();
  // A Business seat can report a Plus/Pro allowance. That describes the
  // quota, while the membership still identifies the workspace's plan.
  if (/business|team|enterprise|education|(?:^|_)edu(?:_|$)|k12/i.test(membership)) return membership;
  return workspace?.usage?.plan || membership;
}

function codexCurrentPlan(account) {
  const selected = codexSelectedWorkspace(account);
  if (account?.workspaceInfo?.status === 'checked') return codexWorkspacePlan(selected) || '';
  return account?.plan || '';
}

function codexPlanName(plan) {
  const normalized = String(plan || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const labels = { ...codexPlans, team: 'Business', prolite: 'Pro Lite', pro_lite: 'Pro Lite', edu: 'Education', k12: 'Education',
    chatgpt_business: 'Business', chatgpt_team: 'Business', chatgpt_enterprise: 'Enterprise',
    business_basic: 'Business Basic', chatgpt_business_basic: 'Business Basic',
    business_premium: 'Business Premium', chatgpt_business_premium: 'Business Premium' };
  return labels[normalized] || plan || 'Plan unreported';
}

function codexWorkspaceName(workspace) {
  return workspace.name || (workspace.structure === 'personal' ? 'Personal workspace' : `${codexPlanName(codexWorkspacePlan(workspace))} workspace`);
}

function hasCodexWindow(account, key) {
  return Number.isFinite(account.remaining[key]) || Boolean(account.resets[key] || account.windowMinutes?.[key]);
}

function codexWindowLabel(key, minutes) {
  if (!minutes) return codexWindows[key];
  if (minutes === 10080) return 'Weekly';
  if (minutes === 43200) return 'Monthly';
  if (minutes % 1440 === 0) return `${minutes / 1440}-day`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour`;
  return `${minutes}-minute`;
}

function codexQuotaEntries(account) {
  const selected = codexSelectedWorkspace(account);
  if (selected) return codexWorkspaceQuotaEntries(selected.usage);
  // Only current workspace data can establish readiness after a live check.
  if (account.workspaceInfo) return [];
  return codexPoolQuotaEntries(account);
}

function codexPoolQuotaEntries(account) {
  const entries = Object.entries(codexWindows).filter(([key]) => hasCodexWindow(account, key))
    .map(([key]) => ({ key, label: codexWindowLabel(key, account.windowMinutes?.[key]), remaining: account.remaining[key], resetAt: account.resets[key] }));
  for (const quota of account.additionalQuotas || []) {
    const windows = [['primary', quota.primary], ['secondary', quota.secondary]].filter(([, value]) => value);
    for (const [key, value] of windows) {
      const period = codexWindowLabel(key, value.windowMinutes);
      entries.push({ key: `additional-${key}`, label: `${quota.label}${period ? ` · ${period}` : ''}`,
        remaining: value.remaining, resetAt: value.resetAt, windowMinutes: value.windowMinutes });
    }
  }
  return entries.map(currentCodexWindow);
}

function currentCodexWindow(value) {
  const reset = Date.parse(value.resetAt);
  return Number.isFinite(reset) && reset <= Date.now() ? { ...value, remaining: null, resetAt: null } : value;
}

function codexWorkspaceQuotaEntries(usage) {
  const entries = [];
  for (const key of ['primary', 'secondary']) {
    const value = usage?.[key] && currentCodexWindow(usage[key]);
    if (value) entries.push({ key, label: codexWindowLabel(key, value.minutes), remaining: value.remaining, resetAt: value.resetAt });
  }
  for (const quota of usage?.additional || []) {
    for (const key of ['primary', 'secondary']) {
      const value = quota[key] && currentCodexWindow(quota[key]);
      if (value) entries.push({ key: `additional-${key}`, label: `${quota.label || 'Additional allowance'} · ${codexWindowLabel(key, value.minutes)}`, remaining: value.remaining, resetAt: value.resetAt });
    }
  }
  return entries;
}

function codexPlanDisplay(account, workspace) {
  return codexPlanName(workspace ? codexWorkspacePlan(workspace) : codexCurrentPlan(account));
}

function codexAllowanceCapacity(windows, credit = {}) {
  const mainQuotas = windows.filter(window => !window.key.startsWith('additional-')).map(window => window.remaining);
  // Main windows together represent a workspace's usable subscription capacity;
  // model-specific counters alone do not establish general account readiness.
  const quota = mainQuotas.length && mainQuotas.every(Number.isFinite) ? Math.min(...mainQuotas) : -1;
  const credits = credit.unlimited ? Infinity : Number.isFinite(credit.balance) ? credit.balance : credit.available === false ? 0 : -1;
  return { ready: quota > 0 || credits > 0, quota, credits };
}

function compareCodexAllowance(left, right) {
  return Math.max(0, right.quota) - Math.max(0, left.quota)
    || right.credits - left.credits || right.quota - left.quota;
}

function codexAccountCapacity(account, workspace = codexSelectedWorkspace(account)) {
  const capacity = workspace?.available === false ? codexAllowanceCapacity([])
    : workspace ? codexAllowanceCapacity(codexWorkspaceQuotaEntries(workspace.usage), workspace.usage?.credits)
      : codexAllowanceCapacity(codexQuotaEntries(account), codexAccountCredits(account));
  const active = account.status === 'active';
  return { ...capacity, active, ready: active && capacity.ready };
}

function codexPlanRows(accounts) {
  const rows = accounts.flatMap(account => {
    const workspaces = account.workspaceInfo?.status === 'checked' && account.workspaceInfo.routingSupported
      ? account.workspaceInfo.workspaces.filter(workspace => !workspace.selected && workspace.available && workspace.reference)
      : [];
    return [codexSelectedWorkspace(account), ...workspaces].map(workspace => ({
      account, workspace, plan: codexPlanGroup(account, workspace), ...codexAccountCapacity(account, workspace),
    }));
  });
  return rows.sort((left, right) => right.ready - left.ready || right.active - left.active
      || compareCodexAllowance(left, right)
      || left.account.label.localeCompare(right.account.label));
}

function codexPercentLeft(value) {
  if (!Number.isFinite(value)) return 'Unreported';
  return value > 0 && value < 0.1 ? '&lt;0.1%' : value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%';
}

function codexCreditText(credit) {
  if (credit?.unlimited) return 'Unlimited';
  if (Number.isFinite(credit?.balance)) return credit.balance > 0 && credit.balance < 0.01 ? '<0.01' : credit.balance.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return credit?.available === false ? '0' : credit?.available ? 'Available' : 'Unreported';
}

function codexAccountCredits(account) {
  const selected = codexSelectedWorkspace(account);
  if (selected) return selected.usage?.credits || {};
  return account.workspaceInfo ? {} : (account.credits || {});
}

// Keep a failed refresh readable without promoting old data to a live
// workspace, using it for ranking, or attributing it to a different seat.
function codexDisplayedAllowance(account, workspace) {
  if (workspace) return { windows: codexWorkspaceQuotaEntries(workspace.usage), credit: workspace.usage?.credits || {} };
  if (account.status === 'active' && account.workspaceInfo?.status === 'unavailable') {
    const previous = account.workspaceInfo.workspaces.find(item => item.selected && item.available !== false);
    const windows = previous?.usage ? codexWorkspaceQuotaEntries(previous.usage) : codexPoolQuotaEntries(account);
    const credit = (previous?.usage ? previous.usage.credits : account.credits) || {};
    return { windows, credit, lastReported: windows.some(item => Number.isFinite(item.remaining))
      || credit.unlimited || Number.isFinite(credit.balance) || typeof credit.available === 'boolean' };
  }
  return { windows: codexQuotaEntries(account), credit: codexAccountCredits(account) };
}

function codexAssignedAgents(account) {
  return account.id ? (state.data?.agents || []).filter(item => item.codexPoolAccountId === account.id) : [];
}

function codexSlotLabel(account, duplicate = false) {
  const label = String(account.label || 'Pool account');
  const workspace = String(account.workspaceLabel || '').trim();
  const name = workspace && !label.toLowerCase().includes(workspace.toLowerCase()) ? `${label} · ${workspace}` : label;
  return duplicate && account.id ? `${name} · ${account.id.slice(-8)}` : name;
}

function codexAccountRow(account, duplicate = false, workspace = codexSelectedWorkspace(account)) {
  const workspaceRef = workspace && !workspace.selected ? workspace.reference : '';
  const active = account.id === codexSelectedAccountId && workspaceRef === codexSelectedWorkspaceRef;
  const capacity = codexAccountCapacity(account, workspace);
  const status = codexAllowanceStatus(account, workspace, capacity);
  const needsSignIn = account.status === 'reauth_required' || account.workspaceInfo?.status === 'sign_in_needed';
  const checking = account.workspaceInfo?.status === 'checking';
  const { windows, credit, lastReported } = codexDisplayedAllowance(account, workspace);
  const quotas = windows
    .map(window => `<span>${escapeHtml(window.label)} <strong>${codexPercentLeft(window.remaining)}</strong></span>`);
  const credits = escapeHtml(codexCreditText(credit));
  const assigned = workspace?.reference ? codexWorkspaceAssignedAgents(account, workspace) : codexAssignedAgents(account);
  const label = escapeHtml(codexSlotLabel(workspaceRef ? { ...account, workspaceLabel: '' } : account, duplicate));
  return `<tr${active ? ' class="codex-row-selected"' : ''}>
    <th scope="row">${account.id ? `<button type="button" class="text-button codex-row-account" data-codex-open-account="${escapeHtml(account.id)}" data-codex-workspace="${escapeHtml(workspaceRef)}" aria-expanded="${active}" aria-controls="codexAccountDetails" title="${label}">${label}</button>` : label}${workspace ? `<small class="codex-row-workspace">${escapeHtml(codexWorkspaceName(workspace))}${workspace.selected ? ' · Pool default' : ''}</small>` : ''}</th>
    <td><div class="codex-row-quotas">${lastReported ? '<small>Last reported</small>' : ''}${checking ? 'Checking…' : needsSignIn ? 'Sign in to see quota' : quotas.join('') || '<span>Unreported</span>'}</div></td>
    <td class="codex-row-credits">${checking ? 'Checking…' : needsSignIn ? '—' : credits}</td>
    <td><span class="status-badge${capacity.ready ? '' : capacity.active ? ' codex-status-muted' : ' warn'}">${escapeHtml(status)}</span></td>
    <td class="codex-row-agent">${escapeHtml(assigned.map(item => item.name).join(', ') || 'Unassigned')}</td>
  </tr>`;
}

function codexAccountButton(accountId, workspaceRef) {
  return codexRoot.querySelector(`[data-codex-open-account="${CSS.escape(accountId)}"][data-codex-workspace="${CSS.escape(workspaceRef)}"]`);
}

function renderCodexAccounts() {
  const selected = codexPoolAccounts.find(account => account.id && account.id === codexSelectedAccountId);
  const rowsByPlan = codexPlanRows(codexPoolAccounts);
  const selectedWorkspace = codexSelectedWorkspaceRef ? rowsByPlan.find(row => row.account === selected
    && !row.workspace?.selected && row.workspace?.reference === codexSelectedWorkspaceRef)?.workspace : null;
  const slotCounts = new Map();
  for (const account of codexPoolAccounts) {
    const label = codexSlotLabel(account).toLowerCase();
    slotCounts.set(label, (slotCounts.get(label) || 0) + 1);
  }
  const isDuplicate = account => slotCounts.get(codexSlotLabel(account).toLowerCase()) > 1;
  if (!selected) codexSelectedAccountId = '';
  if (!selectedWorkspace) codexSelectedWorkspaceRef = '';
  const count = codexRoot.querySelector('#codexPoolCount');
  const countText = !codexPoolAccounts.length ? 'No accounts connected. Use Add account to get started.'
    : `${codexPoolAccounts.length} ${codexPoolAccounts.length === 1 ? 'account' : 'accounts'} · Ready workspaces first within each plan`;
  if (count.textContent !== countText) count.textContent = countText;
  const focusedRow = document.activeElement?.dataset;
  for (const group of codexRoot.querySelectorAll('[data-codex-plan]')) {
    const planRows = rowsByPlan.filter(row => row.plan === group.dataset.codexPlan);
    group.hidden = !planRows.length;
    group.querySelector('summary span').textContent = planRows.length;
    const body = group.querySelector('tbody');
    const rows = planRows.map(({ account, workspace }) => codexAccountRow(account, isDuplicate(account), workspace)).join('');
    if (body.renderedHtml !== rows) {
      body.innerHTML = rows;
      body.renderedHtml = rows;
    }
  }
  if (focusedRow?.codexOpenAccount && document.activeElement === document.body) {
    (codexAccountButton(focusedRow.codexOpenAccount, focusedRow.codexWorkspace || '')
      || codexAccountButton(focusedRow.codexOpenAccount, ''))?.focus({ preventScroll:true });
  }
  const panel = codexRoot.querySelector('#codexAccountDetails');
  panel.hidden = !selected;
  const content = panel.querySelector('.codex-details-content');
  const details = selected ? codexAccountCard(selected, isDuplicate(selected), selectedWorkspace) : '';
  if (content.renderedHtml !== details &&
      (content.dataset.account !== codexSelectedAccountId || !content.contains(document.activeElement))) {
    content.innerHTML = details;
    content.renderedHtml = details;
    content.dataset.account = codexSelectedAccountId;
  }
}

window.addEventListener('hexigrid:rendered', () => {
  if (codexPoolAccounts.length && codexRoot.getClientRects().length) renderCodexAccounts();
});
codexRoot.querySelector('#codexAccountDetails').addEventListener('focusout', () => {
  setTimeout(() => {
    const panel = codexRoot.querySelector('#codexAccountDetails');
    if (!panel.contains(document.activeElement)) renderCodexAccounts();
  }, 0);
});

function codexStatusLabel(status) {
  return ({ active: 'Active', quota_exceeded: 'Usage limit reached', rate_limited: 'Rate limited', reauth_required: 'Sign-in needed' })[status]
    || (status || 'Status unreported').replaceAll('_', ' ');
}

function codexAllowanceStatus(account, workspace, capacity) {
  if (!capacity.active) return codexStatusLabel(account.status);
  if (capacity.ready) return 'Ready';
  if (workspace?.available === false) return 'Access unavailable';
  if (account.workspaceInfo?.status === 'sign_in_needed') return 'Sign-in needed';
  if (account.workspaceInfo?.status === 'checking') return 'Checking…';
  if (account.workspaceInfo?.status === 'unavailable') return 'Refresh needed';
  if (capacity.quota === 0 && capacity.credits === 0) return 'Usage limit reached';
  if (capacity.quota === 0) return 'Allowance exhausted';
  return 'Allowance unknown';
}

function codexWorkspaceDetails(account) {
  if (account.workspaceInfo?.status !== 'checked' || !account.workspaceInfo.workspaces.length) return '';
  const selectionKnown = account.workspaceInfo.workspaces.some(workspace => workspace.selected);
  const cards = account.workspaceInfo.workspaces.map(workspace => {
    const entries = codexWorkspaceQuotaEntries(workspace.usage);
    const allowance = entries.map(window => {
      const reset = Date.parse(window.resetAt);
      return `<div class="codex-allowance"><div><strong>${escapeHtml(window.label)}</strong><span>${Number.isFinite(window.remaining) ? `${codexPercentLeft(window.remaining)} left` : 'Unreported'}</span></div>
        ${Number.isFinite(window.remaining) ? `<progress aria-label="${escapeHtml(codexWorkspaceName(workspace) + ' ' + window.label)} allowance remaining" max="100" value="${window.remaining}"${window.remaining < 25 ? ' class="low-quota"' : ''}></progress>` : ''}
        ${Number.isFinite(reset) ? `<small>Resets ${escapeHtml(new Date(reset).toLocaleString())}</small>` : ''}</div>`;
    }).join('');
    const credits = workspace.usage?.credits;
    const balance = credits?.unlimited ? 'Unlimited' : Number.isFinite(credits?.balance) ? credits.balance.toLocaleString(undefined, { maximumFractionDigits: 8 })
      : credits?.available === false ? 'No purchased credits' : credits?.available ? 'Available · balance unreported' : 'Unreported';
    const state = !workspace.available ? 'Access unavailable' : workspace.selected ? 'Pool default' :
      account.workspaceInfo.routingSupported && workspace.reference ? 'Selectable for agents' : selectionKnown ? 'Allowance only' : 'Pool default unreported';
    const assignedAgents = codexWorkspaceAssignedAgents(account, workspace);
    const assignedLabel = assignedAgents.length ? `Assigned agents: ${assignedAgents.map(agent => escapeHtml(agent.name || 'Unnamed agent')).join(', ')}` : '';
    return `<section class="codex-workspace-card"><div class="codex-workspace-card-heading"><strong>${escapeHtml(codexWorkspaceName(workspace))}</strong><small>${state}</small></div>
      <small>${escapeHtml(codexPlanName(codexWorkspacePlan(workspace)))}</small>
      ${assignedLabel ? `<small class="codex-workspace-assignees">${assignedLabel}</small>` : ''}
      <div class="codex-allowances">${allowance || '<p>Allowance unreported.</p>'}</div>
      <small>Purchased credits: ${escapeHtml(balance)}</small></section>`;
  }).join('');
  const checked = Date.parse(account.workspaceInfo.checkedAt);
  return `<section class="codex-workspace-details"><h4>Workspaces</h4>${Number.isFinite(checked) ? `<small>Checked ${escapeHtml(new Date(checked).toLocaleString())}</small>` : ''}${cards}</section>`;
}

function codexAccountCard(account, duplicate = false, workspace = null) {
  const selected = workspace || codexSelectedWorkspace(account);
  const { windows, credit, lastReported } = codexDisplayedAllowance(account, selected);
  const capacity = codexAccountCapacity(account, selected);
  const balance = credit.unlimited ? 'Unlimited' : Number.isFinite(credit.balance) ? credit.balance.toLocaleString(undefined,{maximumFractionDigits:8})
    : credit.available === false ? 'No purchased credits' : credit.available ? 'Available · balance unreported' : 'Balance unreported';
  const usage = windows.map(window => {
    const label = window.label;
    const remaining = Number.isFinite(window.remaining) ? `${codexPercentLeft(window.remaining)} left` : 'Unreported';
    const reset = Date.parse(window.resetAt);
    return `<div class="codex-allowance">
      <div><strong>${escapeHtml(label)}</strong><span>${remaining}</span></div>
      ${Number.isFinite(window.remaining) ? `<progress aria-label="${escapeHtml(label)} allowance remaining" max="100" value="${window.remaining}"${window.remaining < 25 ? ' class="low-quota"' : ''}></progress>` : ''}
      ${Number.isFinite(reset) ? `<small>Resets ${escapeHtml(new Date(reset).toLocaleString())}</small>` : ''}
    </div>`;
  }).join('');
  const accountContext = (workspace ? [codexWorkspaceName(workspace)] : [account.seatType && `Seat: ${account.seatType}`, account.workspaceLabel]).filter(Boolean).map(escapeHtml).join(' · ');
  const workspaceDetails = codexWorkspaceDetails(account);
  const liveUnavailable = account.workspaceInfo && account.workspaceInfo.status !== 'checked';
  return `<article class="codex-account-card">
    <header><strong>${escapeHtml(codexSlotLabel(workspace ? { ...account, workspaceLabel: '' } : account, duplicate))}</strong><span>${liveUnavailable ? 'Last known: ' : ''}${escapeHtml(codexPlanDisplay(account, workspace))}</span></header>
    ${accountContext ? `<p class="codex-account-context">${accountContext}</p>` : ''}
    <div class="codex-state"><span class="status-badge${capacity.ready ? '' : ' warn'}">${escapeHtml(codexAllowanceStatus(account, selected, capacity))}</span>
      ${account.id && (account.status === 'reauth_required' || account.workspaceInfo?.status === 'sign_in_needed') ? `<button class="text-button" type="button" data-codex-signin="${escapeHtml(account.id)}">Reauthorize</button>` : ''}</div>
    ${lastReported ? '<p>Last reported pool allowance and credits. Refresh to check current usage.</p>' : ''}
    ${workspaceDetails || `<div class="codex-allowances">${usage || (account.workspaceInfo?.status === 'checking' ? '<p>Checking current allowance…</p>' : liveUnavailable ? '<p>Current allowance unavailable. Reauthorize if sign-in is needed, then refresh.</p>' : '<p>No allowance reported by Codex LB.</p>')}</div>`}
    <dl class="codex-account-metrics">
      ${workspaceDetails ? '' : `<div><dt>Purchased credits</dt><dd>${balance}</dd></div>`}
      <div><dt>Recorded usage</dt><dd>${Number.isFinite(account.requests) ? account.requests.toLocaleString() + ' requests' : 'Requests unreported'}${Number.isFinite(account.tokens) ? ' · ' + account.tokens.toLocaleString() + ' tokens' : ''}</dd></div>
    </dl>
    <footer><span>Agent profiles</span>${codexAssignment(account, workspace)}</footer>
    ${account.id ? `<button type="button" class="secondary-button codex-remove-account" data-codex-remove="${escapeHtml(account.id)}">Remove from pool</button>` : ''}
  </article>`;
}

let activeCodexDeviceSignIn = null;
function codexAssignment(account, workspace = null) {
  const assigned = codexAssignedAgents(account);
  const profiles = assigned.map(item => '<button type="button" data-codex-profile="' + escapeHtml(item.id) + '">' + escapeHtml(item.name) + '</button>').join('');
  const assignLabel = workspace ? `Assign agent to ${codexWorkspaceName(workspace)}` : assigned.length ? 'Assign another profile' : 'Assign agent';
  const assign = account.id && account.assignable
    ? `<button type="button" data-codex-assign="${escapeHtml(account.id)}" data-codex-workspace="${escapeHtml(workspace?.reference || '')}">${escapeHtml(assignLabel)}</button>` : '';
  return `${profiles || '<span>Unassigned</span>'}${assign}`;
}
codexRoot.addEventListener('click', async event => {
  const button = event.target.closest('[data-codex-signin],[data-codex-profile],[data-codex-assign],[data-codex-check],[data-codex-remove]');
  if (!button || button.disabled) return;
  const status = codexRoot.querySelector('#codexSignIn');
  if (button.dataset.codexProfile) return openAgentModal(button.dataset.codexProfile, {section:'model'});
  if (button.dataset.codexAssign) {
    const candidates = state.data.agents.filter(item => item.transport === 'local-opencode' && modelInfo(item.model)?.harnessId === 'codex');
    const select = document.createElement('select');
    select.setAttribute('aria-label','Agent to assign');
    select.add(new Option('Choose an agent',''));
    for (const item of candidates) select.add(new Option(item.name,item.id));
    select.add(new Option('Create a Codex profile','new'));
    select.onchange = () => {
      if (!select.value) return;
      const profile = select.value === 'new' ? null : select.value;
      select.replaceWith(button);
      openAgentModal(profile, { section:'model', codexPoolAccountId:button.dataset.codexAssign, codexPoolWorkspaceRef:button.dataset.codexWorkspace });
    };
    button.replaceWith(select); select.focus(); return;
  }
  if (button.dataset.codexRemove) {
    return removeCodexPoolAccount(button);
  }
  if (activeCodexDeviceSignIn) {
    notify('Finish the current account sign-in before starting another. Use View sign-in instructions to return to it.');
    return;
  }
  const signInAttempt = {};
  activeCodexDeviceSignIn = signInAttempt;
  const releaseSignIn = () => { if (activeCodexDeviceSignIn === signInAttempt) activeCodexDeviceSignIn = null; };
  button.disabled = true;
  try {
    if (!await userConfirm('Connect a Codex account?', 'OpenAI will ask you to authorize this account for your local Codex pool.', 'Start sign-in')) { releaseSignIn(); return; }
    const flow = await api('/api/model-pool/signin',{method:'POST',body:JSON.stringify({accountId:button.dataset.codexSignin,method:button.dataset.signinMethod || 'device',approved:true})});
    const link = document.createElement('a');
    link.href=flow.url; link.target='_blank'; link.rel='noopener noreferrer'; link.textContent='Sign in with OpenAI';
    const check=document.createElement('button');
    check.type='button';check.textContent='Check sign-in';
    const dialog = document.createElement('dialog');
    dialog.className = 'codex-auth-dialog';
    dialog.setAttribute('aria-label','Connect a Codex account');
    dialog.innerHTML = flow.method === 'browser' ? `<h3>Connect a Codex account</h3>
      <p>Open the OpenAI sign-in page and choose the account and workspace if prompted. Return here after signing in.</p>
      <div class="stack-form"><label>Authorization URL<input type="url" data-auth-url readonly></label>
      <details><summary>Sign-in page could not return here?</summary><label>Paste the address from the browser<input type="url" data-auth-callback autocomplete="off"></label><button type="button" data-submit-callback>Complete sign-in</button></details></div>
      <p data-auth-progress role="status" aria-live="polite"></p><div class="codex-auth-actions"></div>` : `<h3>Connect a Codex account</h3>
      <ol>
        <li>In ChatGPT, open your profile menu and go to <strong>Settings → Security</strong> for the account you want to connect.</li>
        <li>Turn on <strong>Enable device code sign-in for Codex, Excel, PowerPoint, and Word</strong>.</li>
        <li>Open the authorization URL and enter the device code on the OpenAI sign-in page. Keep the code private.</li>
        <li>After authorizing, return here. Your account and its usage will appear automatically as the pool reports them.</li>
      </ol><div class="stack-form">
        <label>Authorization URL<input type="url" data-auth-url readonly></label>
        <label>Device code<input type="text" data-auth-code readonly></label>
      </div><p data-auth-progress role="status" aria-live="polite"></p><div class="codex-auth-actions"></div>`;
    const urlField = dialog.querySelector('[data-auth-url]');
    const codeField = dialog.querySelector('[data-auth-code]');
    const progress = dialog.querySelector('[data-auth-progress]');
    const callbackButton = dialog.querySelector('[data-submit-callback]');
    let timer, finished = false;
    async function finishSignIn(result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      releaseSignIn();
      dialog.close();
      flowStatus.textContent = result.status === 'success' ? 'Account connected.' : (result.message || 'Sign-in ended. Start again to connect.');
      await refreshModelPool(true);
    }
    if (callbackButton) callbackButton.onclick = async () => {
      if (finished) return;
      const input = dialog.querySelector('[data-auth-callback]');
      callbackButton.disabled = true;
      try {
        const result = await api('/api/model-pool/signin-callback', { method: 'POST', body: JSON.stringify({ flowId: flow.flowId, callbackUrl: input.value, approved: true }) });
        input.value = '';
        if (result.status === 'success') await finishSignIn(result);
        else progress.textContent = result.message || 'Sign-in could not be completed.';
      } catch (error) { input.value = ''; progress.textContent = error.message; }
      finally { callbackButton.disabled = false; }
    };
    urlField.value = link.href;
    if (codeField) codeField.value = flow.code;
    const actions = dialog.querySelector('.codex-auth-actions');
    link.textContent = 'Open in browser';
    actions.append(link);
    for (const [label, field, copiedMessage] of [
      ['Copy link', urlField, 'Authorization link copied.'],
      ...(codeField ? [['Copy code', codeField, 'Device code copied.']] : []),
    ]) {
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.textContent = label;
      copy.onclick = async () => {
        if (await copyPlainText(field.value, dialog)) {
          notify(copiedMessage);
          return;
        }
        field.focus();
        field.select();
        notify('Clipboard unavailable. Copy the selected text manually.', true);
      };
      actions.append(copy);
    }
    const close = document.createElement('button');
    close.textContent = 'Close';
    close.onclick = () => dialog.close();
    actions.append(check,close);
    const resume = document.createElement('button');
    resume.textContent = 'View sign-in instructions';
    resume.onclick = () => dialog.showModal();
    // Each authorization has its own lifecycle. Replacing the entire status
    // area would detach an earlier dialog and stop checking its flow.
    const flowStatus = document.createElement('div');
    flowStatus.append(resume, dialog);
    status.append(flowStatus);
    dialog.showModal();
    const deadline = Number.isFinite(flow.expiresAt) ? flow.expiresAt : Date.now() + 20 * 60 * 1000;
    async function checkStatus() {
      if (finished || !dialog.isConnected || check.disabled) return;
      clearTimeout(timer);
      check.disabled = true;
      try {
        const result = await api('/api/model-pool/signin-status',{method:'POST',body:JSON.stringify({flowId:flow.flowId,approved:true})});
        if (finished || !dialog.isConnected) return;
        if (result.status !== 'pending') {
          await finishSignIn(result);
          return;
        }
      } catch {
        check.textContent = 'Retry sign-in check';
      } finally {check.disabled = false;}
      if (finished || !dialog.isConnected) return;
      const remaining = deadline - Date.now();
      if (remaining > 0) timer = setTimeout(checkStatus, Math.min(5000, remaining));
      else await finishSignIn({ status: 'error', message: 'The sign-in expired. Start again to connect.' });
    }
    check.onclick = checkStatus;
    timer = setTimeout(checkStatus, Math.min(5000, Math.max(0, deadline - Date.now())));
  } catch(error) { releaseSignIn(); notify(error.message,true); }
  finally {button.disabled=false;}
});

async function removeCodexPoolAccount(button) {
  const account = codexPoolAccounts.find(item => item.id === button.dataset.codexRemove);
  if (!account) { notify('Refresh the pool before removing this account.', true); return; }
  const assigned = codexAssignedAgents(account);
  const names = assigned.map(item => item.name).join(', ');
  const impact = assigned.length
    ? `${names} will remain in HexiGrid and be unpinned from this account. Their profile details, rooms, memories, and chats stay. They will use Direct Codex CLI until you choose another account or provider in each profile.`
    : 'HexiGrid agent profiles are not removed by this action.';
  const confirmed = await userConfirm(`Remove ${account.label} from Codex LB?`, `This removes its saved sign-in from the pool. ${impact} Codex LB usage history is retained. You can add the account again later.`, 'Remove from pool', true);
  if (!confirmed) return;
  button.disabled = true;
  try {
    const result = await api(`/api/model-pool/accounts/${encodeURIComponent(account.id)}`, {
      method: 'DELETE', body: JSON.stringify({ confirmed: true, approved: true })
    });
    codexSelectedAccountId = '';
    await refresh();
    await refreshModelPool(true);
    notify(`Removed from Codex LB. ${result.detachedProfiles} agent profile(s) were kept and can be reassigned.`);
  } catch (error) { notify(error.message, true); }
  finally { button.disabled = false; }
}
