const providerRoot = document.createElement('section');
providerRoot.id = 'view-providers';
providerRoot.className = 'view';
providerRoot.innerHTML = `<div class="page-intro"><div><div class="eyebrow">AI CONNECTIONS</div><h2>Connect your AI</h2></div><button id="returnToOnboarding" class="secondary-button hidden" type="button" data-action="resume-onboarding">Back to setup</button></div>
<div class="integration-help-links"><button type="button" class="text-button" data-action="open-agent-link-invite">Pair an existing agent</button><button type="button" class="text-button" data-view-target="codex-cli">Manage Codex accounts</button><button type="button" class="text-button" data-view-target="models">View available models</button></div>
<div class="connection-kind-grid" role="tablist" aria-label="Connection type">
  <button class="connection-kind" role="tab" tabindex="-1" aria-selected="false" data-connection-kind="harness"><span class="connection-glyph" data-icon="terminal"></span><strong>AI account on this computer</strong><small>Connect an installed AI tool and its signed-in account</small></button>
  <button class="connection-kind active" role="tab" tabindex="0" aria-selected="true" data-connection-kind="api"><span class="connection-glyph" data-icon="key"></span><strong>API key</strong><small>OpenAI, Anthropic, Google, Hugging Face, or compatible</small></button>
  <button class="connection-kind" role="tab" tabindex="-1" aria-selected="false" data-connection-kind="local"><span class="connection-glyph" data-icon="server"></span><strong>Local model app</strong><small>Ollama, LM Studio, or compatible</small></button>
  <button class="connection-kind" role="tab" tabindex="-1" aria-selected="false" data-connection-kind="device"><span class="connection-glyph" data-icon="device"></span><strong>This device</strong><small>Run a model on your phone or browser</small></button>
  <button class="connection-kind hidden" role="tab" tabindex="-1" aria-selected="false" data-connection-kind="phone-app"><span class="connection-glyph" data-icon="phone"></span><strong>AI app on this phone</strong><small>Connect an AI app already installed here</small></button>
</div>
<div class="provider-workbench">
  <form id="providerForm" class="panel stack-form"><div class="eyebrow">NEW CONNECTION</div><h3 id="providerFormTitle">Connect with an API key</h3>
    <label>1. Choose your service<span class="provider-choice-control"><span id="providerPresetMark" class="provider-mark-preview" hidden></span><select id="providerPreset"><option value="" selected disabled>Choose an API provider</option><option value="opencodezen">OpenCode Zen</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option><option value="google">Google Gemini</option><option value="hf">Hugging Face</option><option value="custom">Another compatible API</option></select></span></label>
    <label id="providerKeyLabel">2. Paste your API key<input id="providerKey" type="password" autocomplete="off" placeholder="Encrypted on this device; never saved in page settings"></label>
    <p id="providerHint" class="simple-callout"></p>
    <div id="providerHelpLinks" class="integration-help-links" aria-label="Setup help"></div>
    <details class="advanced-settings"><summary>Connection details</summary><div class="stack-form"><label>Name<input id="providerName" required maxlength="80"></label><label>API address<input id="providerAddress" required type="url"></label><label>API format<select id="providerStyle"><option value="openai-chat">OpenAI-compatible chat</option><option value="openai-responses">OpenAI Responses</option><option value="anthropic">Anthropic Messages</option><option value="google-gemini">Google Gemini</option></select></label><label>Output-token limit <small>Applies to connections created with this value. It limits reply output, not context size or account cost.</small><input id="providerMaxOutputTokens" type="number" min="1" max="32768" step="1" inputmode="numeric" placeholder="Provider default"></label><label>Estimated input-context token limit <small>Optional. Uses the existing estimate of about four characters per token across the prompt and conversation. Over-limit requests are rejected without shortening them. Image prompts are blocked while this limit is set because image tokens cannot be estimated here.</small><input id="providerMaxInputTokens" type="number" min="1" max="1000000" step="1" inputmode="numeric" placeholder="No limit"></label><label>Manual model IDs <small>Usually leave this blank.</small><textarea id="providerModels" rows="3" placeholder="Use only if this service cannot list its models"></textarea></label><label class="checkbox-control"><input id="providerImages" type="checkbox"> This service can also generate images</label></div></details>
    <button class="primary-button" type="submit">Connect and find models</button><p id="providerFeedback" role="status"></p>
  </form>
  <section id="onDevicePanel" class="panel hidden"><div class="eyebrow">BROWSER-NATIVE AI</div><h3>Run a model on this device</h3><p class="panel-copy">No API key and no cloud request. Your browser downloads the selected model once, keeps it in its own private storage, and runs it with your device GPU. The first download can be large.</p><div id="onDeviceSupport" class="simple-callout">Checking whether this browser can run WebGPU…</div><div class="stack-form"><label for="onDeviceModelSearch">Find another model<input id="onDeviceModelSearch" type="search" autocomplete="off" spellcheck="false" placeholder="Search model names"></label><p id="onDeviceModelChoices" class="form-note" aria-live="polite"></p><label for="onDeviceModel">Choose a model<select id="onDeviceModel" disabled><option>Checking supported models…</option></select></label><div id="onDeviceModelInfo" class="model-device-info"></div><small class="form-note">Smaller models use less storage and memory, but may follow complex instructions less reliably. Choose a larger chat model only if this device can run it.</small></div><div class="form-actions"><button class="secondary-button" type="button" data-on-device-refresh>Refresh supported models</button><button class="primary-button" type="button" data-on-device-add disabled>Use this model</button><button class="ghost-button" type="button" data-on-device-clear disabled>Remove download</button></div><p id="onDeviceFeedback" role="status"></p><div class="form-actions"><button class="secondary-button hidden" type="button" data-on-device-cancel>Cancel</button><button class="secondary-button hidden" type="button" data-on-device-retry>Retry</button></div><small class="form-note">This is separate from Ollama and LM Studio. If WebGPU is unavailable, use a local model app or API connection instead.</small></section>
  <section id="phoneAppPanel" class="panel hidden"><div class="eyebrow">INSTALLED PHONE APP</div><h3>Connect Meta AI</h3><p class="panel-copy">Use the Meta AI app already signed in on this phone. When its agent takes a turn, HexiGrid sends that room’s text and enabled memory to the active Meta AI side chat, then saves the reply back into the room.</p><p class="simple-callout">Use a dedicated Meta AI side chat for this agent. Android asks you to enable HexiGrid’s app conversation service once. The service is limited to Meta AI and only reads or sends app text while a HexiGrid reply is active; no other app screens are collected.</p><div id="phoneAppStatus" class="simple-callout" role="status">Checking Meta AI on this phone…</div><div class="form-actions"><button class="primary-button" type="button" data-phone-app-connect>Connect Meta AI</button><button class="secondary-button" type="button" data-phone-app-settings>Manage Android access</button></div><p class="form-note">Meta AI may use the account’s own limits. This connection does not use a HexiGrid API key or model pool.</p></section>
  <section id="harnessPanel" class="panel hidden">
    <header class="harness-setup-heading"><h3>Add a computer tool</h3><button class="secondary-button" type="button" data-harness-scan>Scan tools</button></header>
    <div id="harnessScanFeedback" role="status" class="microcopy"></div>
    <div id="harnessSetupList" class="harness-list"></div>
  </section>
  <section class="panel" aria-labelledby="savedConnectionsTitle">
    <h3 id="savedConnectionsTitle">Your connections</h3>
    <div id="harnessFeedback" role="status"></div>
    <div id="harnessList" class="harness-list" hidden></div>
    <div id="providerList"></div>
    <p id="providerListEmpty" class="empty-state" hidden>No saved connections yet.</p>
  </section>
</div>`;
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
    <p id="codexPoolNotice" class="codex-pool-totals"></p>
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
let poolWorkspaceRefreshIncomplete = false;
let poolLastCompletedAt = 0;
let codexPoolAccounts = [];
let codexSelectedAccountId = '';
let poolStatusCheckedAt = 0;
let poolStatuses = new Map();
let poolStatusRequest = null;
let poolStatusTimer;
window.HexiGridPoolStatus = accountId => Date.now() - poolStatusCheckedAt < codexRefreshMs * 2 ? poolStatuses.get(accountId) || '' : '';
function publishPoolStatuses(accounts) {
  poolStatuses = new Map(accounts.filter(account => account.id).map(account => [account.id, account.status || 'unknown']));
  poolStatusCheckedAt = Date.now();
  window.dispatchEvent(new CustomEvent('hexigrid:pool-status-changed'));
}
async function refreshSharedPoolStatuses() {
  clearTimeout(poolStatusTimer);
  if (!state.data?.agents?.some(agent => agent.codexPoolAccountId)) return;
  if (document.hidden || state.activeView === 'codex-cli') {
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
window.addEventListener('hexigrid:view-change', () => { refreshPoolAgentLabels(); void refreshSharedPoolStatuses(); });
window.addEventListener('hexigrid:rendered', () => { void refreshSharedPoolStatuses(); });
async function refreshModelPool(quiet = false) {
  clearTimeout(poolRefreshTimer);
  const generation = ++poolReadGeneration;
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
    document.querySelector('#codexPoolNotice').textContent = pool.notice;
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
      if (codexPoolAccounts.length) renderCodexAccounts();
      target.textContent = codexPoolAccounts.length
        ? `Refresh failed. Showing the last reported usage. ${error.message}`
        : error.message;
    }
  }
  finally {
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
  if (!accounts.length) { status.textContent = ''; return; }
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
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refreshSharedPoolStatuses();
  if (!document.hidden && codexRoot.getClientRects().length &&
      (poolWorkspaceRefreshIncomplete || (poolLastCompletedAt && Date.now() - poolLastCompletedAt >= codexRefreshMs))) {
    void refreshModelPool(true);
  }
});
codexRoot.addEventListener('click', async event => {
  const button = event.target.closest('[data-pool-refresh], [data-pool-save], [data-codex-open-account], [data-codex-close-details]');
  if (!button || button.disabled) return;
  if (button.hasAttribute('data-codex-close-details') || button.hasAttribute('data-codex-open-account')) {
    const accountId = button.dataset.codexOpenAccount;
    const previous = codexSelectedAccountId;
    codexSelectedAccountId = accountId && accountId !== previous ? accountId : '';
    renderCodexAccounts();
    if (codexSelectedAccountId) codexRoot.querySelector('[data-codex-close-details]').focus({ preventScroll:true });
    else codexRoot.querySelector(`[data-codex-open-account="${CSS.escape(previous)}"]`)?.focus({ preventScroll:true });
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

function providerKeyRequired(address) {
  try { return ['opencode.ai', 'api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'router.huggingface.co'].includes(new URL(address).hostname.toLowerCase()); }
  catch { return false; }
}

const providerNav = document.createElement('button');
providerNav.type = 'button'; providerNav.className = 'nav-item'; providerNav.dataset.view = 'providers';
providerNav.setAttribute('aria-label', 'AI providers'); providerNav.title = 'AI providers';
providerNav.innerHTML = '<span class="nav-icon" data-icon="link" aria-hidden="true"></span><span class="nav-label">AI providers</span>';
document.querySelector('[data-view="settings"]').after(providerNav);

const providerPresets = {
  opencodezen: { name:'OpenCode Zen', address:'https://opencode.ai/zen/v1', style:'openai-responses', key:'2. Paste your OpenCode Zen API key', hint:'OpenCode Zen is an optional cloud connection. Model access and cost depend on the service and model. For a local route, choose Local model app or This device.', guide:'openCodeZen', official:'https://opencode.ai/docs/zen' },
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

window.addEventListener('hexigrid:on-device-load-state', (event) => {
  const detail = event.detail || {};
  if (detail.modelId) lastOnDeviceAttempt = detail.modelId;
  const cancel = document.querySelector('[data-on-device-cancel]');
  const retry = document.querySelector('[data-on-device-retry]');
  cancel.classList.toggle('hidden', detail.cancel !== true);
  retry.classList.toggle('hidden', detail.retry !== true || !lastOnDeviceAttempt);
  if (detail.message) document.querySelector('#onDeviceFeedback').textContent = detail.message;
  else if (detail.state === 'loading') document.querySelector('#onDeviceFeedback').textContent = 'Downloading the on-device model…';
  else if (detail.state === 'ready') document.querySelector('#onDeviceFeedback').textContent = 'The on-device model is ready.';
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
  select.disabled = !visibleModels.length;
  select.value = visibleModels.some((model) => model.id === onDeviceCatalog.selected) ? onDeviceCatalog.selected : '';
  if (choices) choices.textContent = search?.value.trim()
    ? `${visibleModels.length} matching chat model${visibleModels.length === 1 ? '' : 's'}${visibleModels.length ? ' · sorted by estimated graphics memory' : ''}`
    : `Showing ${visibleModels.length} lower-resource chat models. Search to explore more chat models.`;
  const model = visibleModels.find((item) => item.id === select.value);
  const cacheStatus = model && onDeviceCatalog.cache.modelId === model.id ? onDeviceCatalog.cache.status : 'unknown';
  const cacheMessage = cacheStatus === 'cached' ? 'Model files are already saved in this browser.'
    : cacheStatus === 'empty' ? 'No downloaded files yet. They download when you send the first message.'
      : cacheStatus === 'error' ? 'Could not check for downloaded files. Refresh supported models to try again.'
        : 'Checking for downloaded files…';
  info.innerHTML = model ? `<strong>${escapeHtml(model.label)}</strong><span>${model.vramRequiredMB ? `About ${model.vramRequiredMB.toLocaleString()} MB graphics memory` : 'Memory requirement not published'} · ${model.lowResource ? 'lower-resource option' : 'larger model'}</span><small>${cacheMessage}</small>` : search?.value.trim() ? '<span>Choose a matching chat model to see its requirements.</span>' : '';
  add.disabled = !model;
  clear.disabled = !model || cacheStatus !== 'cached';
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

async function addOnDeviceConnection() {
  const model = onDeviceCatalog.models.find((item) => item.id === document.querySelector('#onDeviceModel').value);
  const feedback = document.querySelector('#onDeviceFeedback');
  if (!model) return notify('Choose an on-device model first.', true);
  const button = document.querySelector('[data-on-device-add]');
  button.disabled = true;
  feedback.textContent = 'Adding the browser model…';
  try {
    await api('/api/on-device/providers', { method: 'POST', body: JSON.stringify({ name: `This browser · ${model.label}`, deviceId: onDeviceBrowserId(), models: [model] }) });
    await refresh();
    feedback.textContent = `${model.label} is ready. The first message will download its files.`;
    notify('On-device model added.');
  } catch (error) { feedback.textContent = error.message; }
  finally { renderOnDeviceCatalog(); }
}

async function refreshPhoneAppStatus() {
  const tile = document.querySelector('[data-connection-kind="phone-app"]');
  const target = document.querySelector('#phoneAppStatus');
  const button = document.querySelector('[data-phone-app-connect]');
  const bridge = window.HexiGridAndroidAgentApps;
  if (!tile || !target || !button) return;
  tile.classList.toggle('hidden', !bridge);
  if (!bridge) return;
  try {
    const status = await bridge.status();
    const configured = (state.data?.providers || []).some((provider) => (provider.modelMeta || []).some((model) => model.kind === 'android-app'));
    if (!status.installed) {
      target.textContent = 'Meta AI is not installed on this phone yet.';
      button.disabled = true;
    } else if (!status.shareSupported) {
      target.textContent = 'This version of Meta AI cannot receive room messages from HexiGrid on this phone.';
      button.disabled = true;
    } else if (!status.serviceEnabled) {
      target.textContent = configured ? 'Meta AI is set up. Turn on HexiGrid app conversation access in Android settings to use it.' : 'Meta AI is installed. Connect it once, then turn on HexiGrid app conversation access in Android settings.';
      button.disabled = false;
    } else if (!status.serviceConnected) {
      target.textContent = configured ? 'Meta AI is set up, but HexiGrid’s phone bridge is not running yet.' : 'Meta AI is available. Connect it to add it to your agent list.';
      button.disabled = false;
    } else {
      target.textContent = configured ? 'Meta AI is set up on this phone. Send a room message to verify its reply.' : 'Meta AI is available. Connect it to add it to your agent list.';
      button.disabled = false;
    }
  } catch (error) {
    target.textContent = error.message || 'Could not check Meta AI on this phone.';
    button.disabled = false;
  }
}

async function connectPhoneApp() {
  const button = document.querySelector('[data-phone-app-connect]');
  const target = document.querySelector('#phoneAppStatus');
  const bridge = window.HexiGridAndroidAgentApps;
  if (!bridge || !target) return;
  button.disabled = true;
  target.textContent = 'Connecting Meta AI…';
  try {
    const status = await bridge.status();
    if (!status.installed) throw new Error('Install Meta AI on this phone first.');
    if (!status.shareSupported) throw new Error('This version of Meta AI cannot receive room messages from HexiGrid on this phone.');
    const existing = (state.data.providers || []).some((provider) => (provider.modelMeta || []).some((model) => model.kind === 'android-app'));
    if (!existing) {
      await api('/api/on-device/providers', {
        method: 'POST',
        body: JSON.stringify({
          name: 'Meta AI · this phone',
          deviceId: onDeviceBrowserId(),
          models: [{ id: 'meta-ai-app', label: 'Meta AI app', kind: 'android-app', packageName: bridge.metaAiPackage }]
        })
      });
      await refresh();
    }
    if (!status.serviceEnabled) {
      target.textContent = 'Turn on “HexiGrid app conversation bridge” in the Android settings screen, then return here.';
      await bridge.openSettings();
      return;
    }
    target.textContent = 'Setup is saved. Add Meta AI to an agent, then send a room message to verify a reply.';
    notify('Meta AI setup saved on this phone.');
  } catch (error) { target.textContent = error.message || 'Meta AI could not be connected.'; }
  finally { button.disabled = false; void refreshPhoneAppStatus(); }
}

async function openPhoneAppSettings() {
  try {
    if (!window.HexiGridAndroidAgentApps) throw new Error('Phone app connections are available in the Android app.');
    await window.HexiGridAndroidAgentApps.openSettings();
  } catch (error) { document.querySelector('#phoneAppStatus').textContent = error.message; }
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
let appliedProviderPreset = '';
let providerKeyDestination = '';

function setConnectionKind(kind) {
  document.querySelectorAll('[data-connection-kind]').forEach((button) => { const active=button.dataset.connectionKind===kind; button.classList.toggle('active',active); button.setAttribute('aria-selected',String(active)); button.tabIndex=active?0:-1; });
  document.querySelector('#providerForm').classList.toggle('hidden',kind==='harness' || kind==='device' || kind==='phone-app');
  document.querySelector('#onDevicePanel').classList.toggle('hidden',kind!=='device');
  document.querySelector('#phoneAppPanel').classList.toggle('hidden',kind!=='phone-app');
  document.querySelector('#harnessPanel').classList.toggle('hidden',kind!=='harness');
  if (kind !== activeProviderKind) {
    activeProviderKind = kind;
    const select = document.querySelector('#providerPreset');
    select.innerHTML = kind === 'local'
      ? '<option value="" selected disabled>Choose a local model app</option><option value="ollama">Ollama</option><option value="lmstudio">LM Studio</option><option value="localcustom">Another local model server</option>'
      : '<option value="" selected disabled>Choose an API provider</option><option value="opencodezen">OpenCode Zen</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option><option value="google">Google Gemini</option><option value="hf">Hugging Face</option><option value="custom">Another compatible API</option>';
    document.querySelector('#providerFormTitle').textContent = kind === 'local' ? 'Connect a local model app' : 'Connect with an API key';
    applyProviderPreset();
  }
  if (kind === 'device' && typeof refreshOnDeviceCatalog === 'function') refreshOnDeviceCatalog();
  if (kind === 'phone-app') void refreshPhoneAppStatus();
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

function applyProviderPreset() {
  document.querySelector('#providerFeedback').textContent = '';
  const select = document.querySelector('#providerPreset');
  const preset = providerPresets[select.value];
  const mark = document.querySelector('#providerPresetMark');
  mark.hidden = !preset;
  const marks = window.HexiGridProviderMarks;
  mark.innerHTML = preset && marks ? marks.render(marks.forPreset(select.value), true) : '';
  if (!preset) {
    appliedProviderPreset = '';
    document.querySelector('#providerKey').value = '';
    providerKeyDestination = '';
    document.querySelector('#providerName').value = '';
    document.querySelector('#providerAddress').value = '';
    document.querySelector('#providerStyle').value = 'openai-chat';
    document.querySelector('#providerKeyLabel').firstChild.textContent = '2. API key (if required)';
    document.querySelector('#providerHint').textContent = 'Choose a service above. HexiGrid will show its setup steps before connecting.';
    document.querySelector('#providerHelpLinks').innerHTML = '';
    document.querySelector('.advanced-settings').open = false;
    updateProviderSubmitState();
    return;
  }
  if (appliedProviderPreset !== select.value) {
    appliedProviderPreset = select.value;
    document.querySelector('#providerName').value = preset.name;
    document.querySelector('#providerAddress').value = preset.address;
    document.querySelector('#providerStyle').value = preset.style;
  }
  if (!checkProviderKeyDestination()) document.querySelector('#providerFeedback').textContent = 'API destination changed. Paste a key for the current connection.';
  document.querySelector('#providerKeyLabel').firstChild.textContent = preset.key;
  document.querySelector('#providerHint').textContent = preset.hint;
  document.querySelector('#providerHelpLinks').innerHTML = `<button type="button" class="text-button" data-action="open-guide-topic" data-guide="${preset.guide}">Simple steps</button>${preset.official ? `<a href="${preset.official}" target="_blank" rel="noopener noreferrer">Official guide</a>` : ''}`;
  document.querySelector('.advanced-settings').open = !preset.address || /custom/.test(select.value);
  updateProviderSubmitState();
}

function renderProviders() {
  const saved = state.data?.providers || [];
  const providers = saved.map((p) => {
    const phoneApp = (p.modelMeta || []).some((model) => model.kind === 'android-app');
    const browser = p.kind === 'browser-webllm' && !phoneApp;
    const direct = p.kind === 'browser-cloud';
    const label = phoneApp ? 'App on this phone' : browser ? 'This browser' : direct ? 'Direct from this browser' : p.local ? 'This computer' : 'Cloud API';
    const address = p.invalid ? 'Connection details are unavailable. Set up this service again to reconnect.' : phoneApp ? 'Meta AI app on this phone' : browser ? 'Runs locally in this browser' : p.baseUrl;
    const missingKey = !browser && !phoneApp && !p.hasKey && providerKeyRequired(p.baseUrl);
    const actions = p.invalid ? '' : phoneApp ? `<button class="secondary-button" data-phone-app-check>Check phone connection</button>` : browser ? `<button class="secondary-button" data-provider-test="${p.id}">Check browser</button>` : `<button class="secondary-button" data-provider-test="${p.id}">Refresh models</button><button class="secondary-button" data-provider-key="${p.id}" ${(isHostBrowser() || direct || isStandaloneBrowser()) ? '' : 'disabled'}>Change key</button>`;
    const limits = p.invalid || browser || phoneApp ? '' : `<details class="advanced-settings provider-limits-editor"><summary>Edit token limits</summary><form class="stack-form" data-provider-limits-form="${p.id}" aria-label="Edit token limits for ${escapeHtml(p.name)}"><label>Estimated input-context token limit <small id="provider-input-limit-help-${p.id}">Uses the existing four-characters-per-token estimate; image prompts are rejected while set. Leave blank and save to clear.</small><input aria-describedby="provider-input-limit-help-${p.id}" type="number" min="1" max="1000000" step="1" inputmode="numeric" placeholder="No limit" value="${p.maxInputTokens ?? ''}" data-provider-max-input="${p.id}"></label><label>Output-token limit <small id="provider-output-limit-help-${p.id}">Caps reply output, not context size or account cost. Leave blank and save to clear.</small><input aria-describedby="provider-output-limit-help-${p.id}" type="number" min="1" max="32768" step="1" inputmode="numeric" placeholder="Provider default" value="${p.maxOutputTokens ?? ''}" data-provider-max-output="${p.id}"></label><button type="submit" class="primary-button" data-provider-limits-save="${p.id}">Save limits</button></form></details>`;
    const detail = phoneApp ? '<small>Uses the account signed in to Meta AI. HexiGrid opens Meta AI on this phone for each room turn and returns the reply here.</small>' : direct ? '<small>Encrypted by this browser passcode; direct HTTPS requests use no desktop host.</small>' : browser ? '<small>Model files stay in this browser’s private storage.</small>' : '';
    return `<article class="saved-provider" data-provider-id="${escapeHtml(p.id)}" tabindex="-1"><header><div class="saved-provider-identity">${window.HexiGridProviderMarks.render(window.HexiGridProviderMarks.forProvider(p), true)}<strong>${escapeHtml(p.name)}</strong></div><span class="tag">${p.invalid ? 'NEEDS SETUP' : label}</span></header><p>${escapeHtml(address)}</p><small>${p.invalid ? 'Unavailable' : `${p.modelIds.length} model${p.modelIds.length===1?'':'s'} · ${(p.capabilities || ['chat']).map(capabilityLabel).join(' + ')} · ${missingKey ? 'API key required for chat' : browser || phoneApp ? 'No API key needed' : p.hasKey ? 'Key protected' : 'No key needed'}`}</small>${detail}${p.lastError?`<p class="error-message">${escapeHtml(p.lastError)}</p>`:''}<div class="provider-actions">${actions}<button class="ghost-button" data-provider-remove="${p.id}">Disconnect</button></div>${limits}${p.invalid ? '' : `<div class="provider-key-editor hidden" data-provider-editor="${p.id}"><label>New API key<input type="password" autocomplete="off" data-provider-key-input="${p.id}"></label><button class="primary-button" data-provider-key-save="${p.id}">Save new key</button></div>`}</article>`;
  }).join('');
  document.querySelector('#providerList').innerHTML = providers;
  document.querySelector('[data-connection-kind="phone-app"]')?.classList.toggle('hidden', !window.HexiGridAndroidAgentApps);
  if (typeof renderHarnesses === 'function') renderHarnesses();
}

document.querySelector('#providerPreset').addEventListener('change', applyProviderPreset);
document.querySelector('#providerKey').addEventListener('input', bindProviderKeyDestination);
document.addEventListener('click', (event) => {
  if (event.target.closest('[data-phone-app-connect]')) { event.preventDefault(); void connectPhoneApp(); return; }
  if (event.target.closest('[data-phone-app-settings]')) { event.preventDefault(); void openPhoneAppSettings(); return; }
  if (event.target.closest('[data-phone-app-check]')) { event.preventDefault(); void refreshPhoneAppStatus(); }
});
window.addEventListener('focus', () => { void refreshPhoneAppStatus(); });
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
document.addEventListener('click',(event)=>{const button=event.target.closest('[data-connection-kind]');if(button)setConnectionKind(button.dataset.connectionKind);});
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
  if (button.dataset.onDeviceRetry !== undefined && lastOnDeviceAttempt) window.HexiGridOnDevice?.retryLoad(lastOnDeviceAttempt).catch((error) => { document.querySelector('#onDeviceFeedback').textContent = error.message; });
});
setConnectionKind(isHostBrowser() && !isStandaloneBrowser() ? 'harness' : 'api');
void refreshPhoneAppStatus();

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
    document.querySelector('#providerKey').value = '';
    providerKeyDestination = '';
    document.querySelector('#providerModels').value = '';
    const count = result.provider.modelIds.length;
    const saved = `Added ${result.directBrowser ? 'to this browser' : 'to this computer'} with ${count} model${count === 1 ? '' : 's'}.`;
    const refreshed = await refresh().catch(() => false);
    feedback.textContent = refreshed === false
      ? `${saved} The connection list could not refresh. Reload this page to see the saved connection.`
      : `${saved} Send a message to verify chat access.`;
  } catch(error){feedback.textContent=error.message;} finally {
    controls.forEach((control, index) => { control.disabled = disabledBefore[index]; });
    providerFormSaving = false;
    updateProviderSubmitState();
  }
});

document.addEventListener('click',async(event)=>{
  const button=event.target.closest('[data-provider-test],[data-provider-remove],[data-provider-key],[data-provider-key-save],[data-provider-limits-save]'); if(!button)return;
  const id=button.dataset.providerTest||button.dataset.providerRemove||button.dataset.providerKey||button.dataset.providerKeySave||button.dataset.providerLimitsSave;
  if(button.dataset.providerLimitsSave) event.preventDefault();
  if(button.dataset.providerKey){document.querySelector(`[data-provider-editor="${id}"]`)?.classList.toggle('hidden');return;}
  button.disabled=true;
  try {
    if(button.dataset.providerLimitsSave){const form=document.querySelector(`[data-provider-limits-form="${id}"]`);if(!form?.reportValidity())return;const limits=window.HexiGridProviderLimits||await import('/provider-limits.mjs');const request=limits.createProviderLimitRequest(id,{maxInputTokens:form.querySelector('[data-provider-max-input]').value===''?null:Number(form.querySelector('[data-provider-max-input]').value),maxOutputTokens:form.querySelector('[data-provider-max-output]').value===''?null:Number(form.querySelector('[data-provider-max-output]').value)});const result=await api(request.path,{method:request.method,body:request.body});state.data.providers=(state.data.providers||[]).map(provider=>provider.id===id?result.provider:provider);renderProviders();notify('Provider token limits updated.');}
    else if(button.dataset.providerTest){const result=await api(`/api/providers/${id}/test`,{method:'POST'});notify(result.message);await refresh();}
    else if(button.dataset.providerRemove){
      const prefix = `provider:${id}:`;
      const affected = (state.data?.agents || []).filter(agent => String(agent.model || '').startsWith(prefix)).length;
      const defaultAffected = String(state.data?.settings?.model || '').startsWith(prefix);
      const detail = `Its protected API key will be removed from this device. ${affected ? `${affected} agent profile${affected === 1 ? '' : 's'} will be kept and need a new model. ` : ''}${defaultAffected ? 'The workspace default will change to an available model.' : ''}`;
      if(!await userConfirm('Disconnect this service?',detail,'Disconnect',true))return;
      await api(`/api/providers/${id}`,{method:'DELETE'});await refresh();
    }
    else {const field=document.querySelector(`[data-provider-key-input="${id}"]`);if(!field.value)return notify('Paste the new key first.',true);await api(`/api/providers/${id}/key`,{method:'PUT',redirect:'error',body:JSON.stringify({apiKey:field.value})});field.value='';await refresh();notify('Protected API key updated.');}
  }catch(error){notify(error.message,true);}finally{button.disabled=false;}
});

function codexPlanGroup(account) {
  // A saved pool plan is only a last-known value while a live check is pending
  // or unavailable; do not sort it as a current subscription.
  if (typeof account !== 'string' && account?.workspaceInfo && account.workspaceInfo.status !== 'checked') return 'other';
  const plan = typeof account === 'string' ? account : codexCurrentPlan(account);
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

function codexWorkspaceLabel(workspace, fallbackPlan = '') {
  if (!workspace) return codexPlanName(fallbackPlan);
  const name = codexWorkspaceName(workspace);
  const plan = codexPlanName(codexWorkspacePlan(workspace));
  return name.toLowerCase().includes(plan.toLowerCase()) ? name : `${name} (${plan})`;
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
  // Once a live workspace check has run, a missing selection or failed check
  // cannot safely be replaced with the pool's older saved allowance.
  if (account.workspaceInfo) return [];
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
  return entries;
}

function codexWorkspaceQuotaEntries(usage) {
  const entries = [];
  const current = value => {
    const reset = Date.parse(value.resetAt);
    return Number.isFinite(reset) && reset <= Date.now() ? { ...value, remaining: null, resetAt: null } : value;
  };
  for (const key of ['primary', 'secondary']) {
    const value = usage?.[key] && current(usage[key]);
    if (value) entries.push({ key, label: codexWindowLabel(key, value.minutes), remaining: value.remaining, resetAt: value.resetAt });
  }
  for (const quota of usage?.additional || []) {
    for (const key of ['primary', 'secondary']) {
      const value = quota[key] && current(quota[key]);
      if (value) entries.push({ key: `additional-${key}`, label: `${quota.label || 'Additional allowance'} · ${codexWindowLabel(key, value.minutes)}`, remaining: value.remaining, resetAt: value.resetAt });
    }
  }
  return entries;
}

function codexPlanDisplay(account) {
  return codexPlanName(codexCurrentPlan(account));
}

function codexAccountCapacity(account) {
  const windows = codexQuotaEntries(account);
  const mainQuotas = windows.filter(window => !window.key.startsWith('additional-')).map(window => window.remaining);
  // Main windows together represent an account's usable subscription capacity;
  // model-specific counters alone do not establish general account readiness.
  const quota = mainQuotas.length && mainQuotas.every(Number.isFinite) ? Math.min(...mainQuotas) : -1;
  const credit = codexAccountCredits(account);
  const credits = credit.unlimited ? Infinity : Number.isFinite(credit.balance) ? credit.balance : credit.available === false ? 0 : -1;
  const active = account.status === 'active';
  return { active, ready: active && (quota > 0 || credits > 0), quota, credits };
}

function orderCodexAccounts(accounts) {
  return accounts.map(account => ({ account, ...codexAccountCapacity(account) }))
    .sort((left, right) => right.ready - left.ready || right.active - left.active
      || Math.max(0, right.quota) - Math.max(0, left.quota)
      || right.credits - left.credits || right.quota - left.quota
      || left.account.label.localeCompare(right.account.label))
    .map(entry => entry.account);
}

function codexPercentLeft(value) {
  if (!Number.isFinite(value)) return 'Unreported';
  return value > 0 && value < 0.1 ? '&lt;0.1%' : value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%';
}

function codexCreditText(credit) {
  if (credit?.unlimited) return 'Unlimited';
  if (Number.isFinite(credit?.balance)) return credit.balance > 0 && credit.balance < 0.01 ? '<0.01' : credit.balance.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return credit?.available === false ? '0' : 'Unreported';
}

function codexAccountCredits(account) {
  const selected = codexSelectedWorkspace(account);
  if (selected) return selected.usage?.credits || {};
  return account.workspaceInfo ? {} : (account.credits || {});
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

function codexAccountRow(account, duplicate = false) {
  const active = account.id === codexSelectedAccountId;
  const capacity = codexAccountCapacity(account);
  const status = capacity.ready ? 'Ready' : codexStatusLabel(account.status);
  const selected = codexSelectedWorkspace(account);
  const others = (account.workspaceInfo?.workspaces || []).filter(workspace => !workspace.selected && workspace.available);
  const prefix = others.length ? `${codexWorkspaceLabel(selected, codexCurrentPlan(account))} · ` : '';
  const quotas = codexQuotaEntries(account)
    .map(window => `<span>${escapeHtml(prefix + window.label)} <strong>${codexPercentLeft(window.remaining)}</strong></span>`);
  for (const workspace of others) {
    const entries = codexWorkspaceQuotaEntries(workspace.usage);
    if (entries.length) quotas.push(...entries.map(window => `<span>${escapeHtml(codexWorkspaceLabel(workspace) + ' · ' + window.label)} <strong>${codexPercentLeft(window.remaining)}</strong></span>`));
    else quotas.push(`<span>${escapeHtml(codexWorkspaceLabel(workspace))} · Unreported</span>`);
  }
  const selectedCredits = codexCreditText(codexAccountCredits(account));
  const credits = others.length
    ? [`${codexWorkspaceLabel(selected, codexCurrentPlan(account))} · ${selectedCredits}`, ...others.map(workspace => `${codexWorkspaceLabel(workspace)} · ${codexCreditText(workspace.usage?.credits)}`)]
      .map(value => `<span>${escapeHtml(value)}</span>`).join('')
    : escapeHtml(selectedCredits);
  const label = escapeHtml(codexSlotLabel(account, duplicate));
  return `<tr${active ? ' class="codex-row-selected"' : ''}>
    <th scope="row">${account.id ? `<button type="button" class="text-button codex-row-account" data-codex-open-account="${escapeHtml(account.id)}" aria-expanded="${active}" aria-controls="codexAccountDetails" title="${label}">${label}</button>` : label}${others.length ? `<small class="codex-row-workspace">${selected ? `Pool uses ${escapeHtml(codexWorkspaceLabel(selected))}` : 'Pool workspace unreported'}</small>` : ''}</th>
    <td><div class="codex-row-quotas">${quotas.join('') || `<span>${account.workspaceInfo?.status === 'checking' ? 'Checking…' : 'Unreported'}</span>`}</div></td>
    <td class="codex-row-credits">${account.workspaceInfo?.status === 'checking' ? 'Checking…' : credits}</td>
    <td><span class="status-badge${capacity.ready ? '' : capacity.active ? ' codex-status-muted' : ' warn'}">${escapeHtml(status)}</span></td>
    <td class="codex-row-agent">${escapeHtml(codexAssignedAgents(account).map(item => item.name).join(', ') || 'Unassigned')}</td>
  </tr>`;
}

function renderCodexAccounts() {
  const selected = codexPoolAccounts.find(account => account.id && account.id === codexSelectedAccountId);
  const slotCounts = new Map();
  for (const account of codexPoolAccounts) {
    const label = codexSlotLabel(account).toLowerCase();
    slotCounts.set(label, (slotCounts.get(label) || 0) + 1);
  }
  const isDuplicate = account => slotCounts.get(codexSlotLabel(account).toLowerCase()) > 1;
  if (!selected) codexSelectedAccountId = '';
  const count = codexRoot.querySelector('#codexPoolCount');
  const countText = !codexPoolAccounts.length ? 'No accounts connected. Use Add account to get started.'
    : `${codexPoolAccounts.length} ${codexPoolAccounts.length === 1 ? 'account' : 'accounts'} · Ready accounts first within each plan`;
  if (count.textContent !== countText) count.textContent = countText;
  const focusedAccount = document.activeElement?.dataset.codexOpenAccount;
  for (const group of codexRoot.querySelectorAll('[data-codex-plan]')) {
    const accounts = codexPoolAccounts.filter(account => codexPlanGroup(account) === group.dataset.codexPlan);
    group.hidden = !accounts.length;
    group.querySelector('summary span').textContent = accounts.length;
    const body = group.querySelector('tbody');
    const rows = orderCodexAccounts(accounts).map(account => codexAccountRow(account, isDuplicate(account))).join('');
    if (body.renderedHtml !== rows) {
      body.innerHTML = rows;
      body.renderedHtml = rows;
    }
  }
  if (focusedAccount && document.activeElement === document.body) {
    codexRoot.querySelector(`[data-codex-open-account="${CSS.escape(focusedAccount)}"]`)?.focus({ preventScroll:true });
  }
  const panel = codexRoot.querySelector('#codexAccountDetails');
  panel.hidden = !selected;
  const content = panel.querySelector('.codex-details-content');
  const details = selected ? codexAccountCard(selected, isDuplicate(selected)) : '';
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
      : credits?.available === false ? 'No purchased credits' : 'Unreported';
    const state = workspace.selected ? (workspace.available ? 'Used by pool' : 'Used by pool · access unavailable') : !workspace.available ? 'Access unavailable' : selectionKnown ? 'Not selected in pool' : 'Pool selection unreported';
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

function codexAccountCard(account, duplicate = false) {
  const windows = codexQuotaEntries(account);
  const credit = codexAccountCredits(account);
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
  const accountContext = [account.seatType && `Seat: ${account.seatType}`, account.workspaceLabel].filter(Boolean).map(escapeHtml).join(' · ');
  const workspaceDetails = codexWorkspaceDetails(account);
  const liveUnavailable = account.workspaceInfo && account.workspaceInfo.status !== 'checked';
  return `<article class="codex-account-card">
    <header><strong>${escapeHtml(codexSlotLabel(account, duplicate))}</strong><span>${liveUnavailable ? 'Last known: ' : ''}${escapeHtml(codexPlanDisplay(account))}</span></header>
    ${accountContext ? `<p class="codex-account-context">${accountContext}</p>` : ''}
    <div class="codex-state"><span class="status-badge${account.status === 'active' ? '' : ' warn'}">${escapeHtml(codexStatusLabel(account.status))}</span>
      ${account.status === 'reauth_required' ? `<button class="text-button" type="button" data-codex-signin="${escapeHtml(account.id)}">Reauthorize</button>` : ''}</div>
    ${workspaceDetails || `<div class="codex-allowances">${usage || (account.workspaceInfo?.status === 'checking' ? '<p>Checking current allowance…</p>' : liveUnavailable ? '<p>Current allowance unavailable. Reauthorize if sign-in is needed, then refresh.</p>' : '<p>No allowance reported by Codex LB.</p>')}</div>`}
    <dl class="codex-account-metrics">
      ${workspaceDetails ? '' : `<div><dt>Purchased credits</dt><dd>${balance}</dd></div>`}
      <div><dt>Recorded usage</dt><dd>${Number.isFinite(account.requests) ? account.requests.toLocaleString() + ' requests' : 'Requests unreported'}${Number.isFinite(account.tokens) ? ' · ' + account.tokens.toLocaleString() + ' tokens' : ''}</dd></div>
    </dl>
    <footer><span>Agent profiles</span>${codexAssignment(account)}</footer>
    ${account.id ? `<button type="button" class="secondary-button codex-remove-account" data-codex-remove="${escapeHtml(account.id)}">Remove from pool</button>` : ''}
  </article>`;
}

let activeCodexDeviceSignIn = null;
function codexAssignment(account) {
  const assigned = codexAssignedAgents(account);
  const profiles = assigned.map(item => '<button type="button" data-codex-profile="' + escapeHtml(item.id) + '">' + escapeHtml(item.name) + '</button>').join('');
  const assign = account.id && account.assignable
    ? '<button type="button" data-codex-assign="' + escapeHtml(account.id) + '">' + (assigned.length ? 'Assign another profile' : 'Assign agent') + '</button>' : '';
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
      openAgentModal(profile, { section:'model', codexPoolAccountId:button.dataset.codexAssign });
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
