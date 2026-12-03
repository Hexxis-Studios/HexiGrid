(() => {
  const vault = () => window.HexiGridBrowserVault;
  const providerApi = () => window.HexiGridBrowserProviders;
  const agentSkillSchema = () => window.HexiGridSkillSchema || import('/agent-skills.mjs');
  const agentSkillContext = () => window.HexiGridAgentSkillContext || import('/agent-skill-context.mjs');
  let active = false;
  const roomTurns = new Map();
  let previousState = null;
  let providerLimitsPromise = null;
  let budgetWritePending = false;
  let providerMigration = null;
  let androidAgentLinkPromise = null;
  const browserUsageReservations = new Map();
  const BROWSER_USAGE_RESERVATION_TTL_MS = 15 * 60 * 1000;
  let usageReservationWriteTail = Promise.resolve();

  const workModes = [
    ['converse', 'Converse', 'Talk, reflect, and use attached context without taking tool actions.', ['conversation']],
    ['setup', 'Connect', 'Set up accounts, models, plugins, and devices. Agent work remains paused.', ['conversation', 'read_local', 'network_read', 'write_workspace']],
    ['plan', 'Plan', 'Inspect allowed information and produce a plan. No writes, execution, delegation, or external changes.', ['conversation', 'read_local', 'network_read']],
    ['goal', 'Goal', 'Pursue a named outcome persistently within available browser capabilities.', ['conversation', 'read_local', 'network_read', 'write_workspace']],
    ['sketch', 'Sketch', 'Create drafts and previews without changing connected services.', ['conversation', 'read_local', 'generate_media']],
    ['research', 'Research', 'Gather and compare information and preserve citations.', ['conversation', 'read_local', 'network_read']],
    ['build', 'Build', 'Use capabilities available safely in this browser.', ['conversation', 'read_local', 'network_read', 'write_workspace', 'self_modify']],
    ['watch', 'Watch', 'Monitor while this browser remains open.', ['conversation', 'read_local', 'network_read']]
  ].map(([id, label, description, capabilities]) => ({ id, label, description, capabilities }));
  const approvalProfiles = [
    { id: 'ask', label: 'Ask for approval', shortLabel: 'Always ask', description: 'Pause before every action outside conversation.' },
    { id: 'review', label: 'Approve for me', shortLabel: 'Risk reviewed', description: 'Proceed with routine work and ask before sensitive or difficult-to-reverse actions.' },
    { id: 'full', label: 'No prompts within grants', shortLabel: 'No prompts', description: 'Proceed without per-action prompts inside existing browser scopes.' }
  ];

  const now = () => new Date().toISOString();
  const id = (prefix) => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  function setStandaloneWorkspaceGoal(settings, value) {
    const current = settings.activeGoal || { title: '', status: 'idle' };
    const history = Array.isArray(settings.goalHistory) ? settings.goalHistory : [];
    const title = typeof value?.title === 'string' ? value.title.trim().slice(0, 240) : '';
    const remember = (goal) => {
      if (!goal?.title) return;
      const entry = { ...goal, id: goal.id || 'active-goal', status: goal.status === 'complete' ? 'complete' : 'archived', archivedAt: now(),
        ...(goal.status !== 'complete' ? { archivedStatus: goal.status || 'active' } : {}) };
      settings.goalHistory = [entry, ...history.filter(item => item?.id !== entry.id)];
    };
    if (!title) {
      remember(current);
      settings.activeGoal = { id: null, title: '', status: 'idle', createdAt: null, updatedAt: now(), completedAt: null };
      return settings.activeGoal;
    }
    const restore = value.id ? history.find(item => item.id === value.id) : null;
    if (restore) {
      if (current.title && (current.id || 'active-goal') !== restore.id) remember(current);
      settings.goalHistory = (settings.goalHistory || history).filter(item => item.id !== restore.id);
      settings.activeGoal = { ...restore, title, status: ['active', 'paused', 'complete'].includes(value.status) ? value.status : 'active',
        archivedAt: null, archivedStatus: null, completedAt: null, updatedAt: now() };
      return settings.activeGoal;
    }
    const same = current.title === title;
    if (current.title && !same) remember(current);
    const status = ['active', 'paused', 'complete'].includes(value.status) ? value.status : same ? current.status || 'active' : 'active';
    settings.activeGoal = { id: same ? current.id || 'active-goal' : id('goal'), title, status,
      createdAt: same ? current.createdAt || now() : now(), updatedAt: now(),
      completedAt: status === 'complete' ? current.status === 'complete' ? current.completedAt || now() : now() : null,
      description: typeof value.description === 'string' ? value.description.slice(0, 4000) : same ? current.description || '' : '' };
    return settings.activeGoal;
  }
  const bodyOf = (options) => options?.body ? JSON.parse(options.body) : {};
  const clean = (value, fallback = '') => String(value ?? '').trim() || fallback;
  const normalizeSpecialties = value => {
    if (!Array.isArray(value) || value.length > 8 || value.some(item => typeof item !== 'string')) throw Object.assign(new Error('Specialties must be a list of up to eight text values.'), { status: 400 });
    const result = [], seen = new Set();
    for (const item of value) {
      const specialty = clean(item).replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ').replace(/\s+/gu, ' ').trim();
      if (!specialty) continue;
      if (specialty.length > 80) throw Object.assign(new Error('Each specialty must be 80 characters or fewer.'), { status: 400 });
      const key = specialty.toLowerCase(); if (!seen.has(key)) { seen.add(key); result.push(specialty); }
    }
    return result;
  };
  const cleanEmail = (value) => { const email = clean(value).toLowerCase().slice(0, 320); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : ''; };
  const communicationDefaults = () => ({
    enabled: true,
    instructions: 'Write like a real person having a clear conversation. Prefer the shortest complete answer. Use ordinary words, vary sentence length, avoid repeated reassurance, and do not stack several adjectives where one will do.',
    examples: [
      { situation: 'A yes or no question', avoid: 'A long technical summary followed by repeated reassurance.', prefer: 'Answer yes or no first, then add one useful sentence if needed.' },
      { situation: 'The owner sounds casual', avoid: 'Formal report language and canned phrases.', prefer: 'Match the casual tone while staying clear and honest.' }
    ]
  });

  function initialState() {
    return {
      version: 1,
      settings: {
        brand: 'HexiGrid', model: '', modelPolicy: 'all-models', approvalPolicy: 'review', workMode: 'converse',
        activeGoal: { id: null, title: '', status: 'idle', createdAt: null, updatedAt: null, completedAt: null }, goalHistory: [], subagents: { enabled: false, maxConcurrent: 1, inheritPolicy: true },
        communicationGuide: communicationDefaults(), owner: { displayName: 'Owner', avatarImage: '' },
        sync: { enabled: false, provider: 'google-drive', status: 'unavailable_in_standalone_browser', encrypted: true, configured: false, lastSyncAt: null },
        auth: { configured: true, provider: 'browser-passcode' }, plugins: { grants: {} }, autoStart: false, setupAcknowledged: false
      },
      agents: [], rooms: [], activity: [], usage: [], providers: [], receipts: [], memories: [], tasks: [], taskRuns: [],
      plugins: [], pluginPublishers: [], mcpServers: [], media: [], runnerProfiles: [], harnessConnections: [], liveTranscripts: [], agentSkills: [],
      evaluationCases: [], evaluationRuns: []
    };
  }

  function failure(status, message, extra = {}) {
    const error = new Error(message);
    error.status = status;
    error.body = { error: message, ...extra };
    throw error;
  }

  function requireUnlocked() {
    try { return vault().read(); } catch (error) { failure(401, error.message, { authRequired: true }); }
  }

  async function androidAgentLink() {
    if (!window.HexiGridAndroidProviderHttp) return null;
    if (window.HexiGridAndroidAgentLink) return window.HexiGridAndroidAgentLink;
    androidAgentLinkPromise ||= import('/android-agent-link-runtime.mjs').then(module => module.default);
    return androidAgentLinkPromise;
  }

  function publicProvider(provider) {
    const { secret, credentialRef, ...safe } = provider;
    return { ...safe, hasKey: Boolean(secret || credentialRef) };
  }

  function safeTraceFields(values = {}) {
    const fields = {};
    const safeId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : null;
    for (const key of ['roomId', 'turnRequestId', 'parentMessageId']) {
      const value = safeId(values[key]);
      if (value) fields[key] = value;
    }
    if (Number.isSafeInteger(values.elapsedMs) && values.elapsedMs >= 0 && values.elapsedMs <= 86_400_000) fields.elapsedMs = values.elapsedMs;
    return fields;
  }

  function routeForModel(state, modelId) {
    const match = String(modelId || '').match(/^provider:([^:]+):(.+)$/);
    if (!match) return null;
    const provider = state.providers.find((item) => item.id === match[1]);
    const capabilities = Array.isArray(provider?.capabilities) ? provider.capabilities : ['chat'];
    return provider && capabilities.includes('chat') ? { provider, model: match[2] } : null;
  }

  function addReceipt(state, values) {
    const { roomId, turnRequestId, parentMessageId, elapsedMs, ...safeValues } = values || {};
    const receipt = { id: id('receipt'), agentId: null, risk: 'low', status: 'completed', source: 'browser', createdAt: now(), ...safeValues,
      ...safeTraceFields({ roomId, turnRequestId, parentMessageId, elapsedMs }) };
    state.receipts.unshift(receipt);
    state.receipts = state.receipts.slice(0, 500);
    return receipt;
  }

  function addActivity(state, kind, text) {
    state.activity.unshift({ id: id('event'), kind, text, createdAt: now() });
    state.activity = state.activity.slice(0, 500);
  }

  async function save(state) {
    const deviceKeys = window.HexiGridAndroidProviderKeys;
    const created = [], replaced = [];
    try {
      if (deviceKeys) for (const provider of state.providers || []) {
        if (provider.secret) {
          const ref = `${provider.id}-${crypto.randomUUID()}`;
          await deviceKeys.put(ref, provider.secret);
          created.push(ref);
          if (provider.credentialRef) replaced.push(provider.credentialRef);
          provider.credentialRef = ref;
          provider.secret = '';
        } else if (provider.clearDeviceKey) {
          if (provider.credentialRef) replaced.push(provider.credentialRef);
          delete provider.credentialRef;
        }
        delete provider.clearDeviceKey;
      }
      await vault().write(state);
    } catch (error) {
      await Promise.allSettled(created.map(ref => deviceKeys.remove(ref)));
      throw error;
    }
    await Promise.allSettled(replaced.map(ref => deviceKeys.remove(ref)));
  }

  async function providerSecret(provider) {
    if (provider.credentialRef && window.HexiGridAndroidProviderKeys) return window.HexiGridAndroidProviderKeys.get(provider.credentialRef);
    return provider.secret || '';
  }

  function providerLimits() {
    if (window.HexiGridProviderLimits) return Promise.resolve(window.HexiGridProviderLimits);
    providerLimitsPromise ||= import('/provider-limits.mjs');
    return providerLimitsPromise;
  }

  function publicState(state) {
    return {
      settings: { ...structuredClone(state.settings), auth: { configured: true, provider: 'browser-passcode' } },
      agents: structuredClone(state.agents), rooms: structuredClone(state.rooms), activity: structuredClone(state.activity), usage: structuredClone(state.usage),
      usageBudget: providerApi().usageBudgetFeedback(state.settings.tokenBudget7d, state.usage),
      bridge: { runnerInstalled: false, model: state.settings.model, port: null, supportedRunnerHarnesses: [], standaloneBrowser: true, modelCatalogError: '' },
      policyCatalog: { workModes, approvalProfiles, riskLevels: ['none', 'low', 'medium', 'high', 'critical'] }, modelCatalog: [], harnesses: [], harnessConnections: [],
      providers: state.providers.map(publicProvider), plugins: [], pluginPublishers: [], tasks: [], taskRuns: [], runnerProfiles: [], receipts: structuredClone(state.receipts),
      mcpServers: [], media: [], memories: structuredClone(state.memories), liveTranscripts: structuredClone(state.liveTranscripts || []), backupRecovery: { localRollbackAvailable: Boolean(previousState) }, communicationDefaults: communicationDefaults(),
      security: { credentialVaultAvailable: true, localStateEncryption: 'browser-passcode-aes-256-gcm', secretFeaturesAvailable: true, standaloneBrowser: true, notice: window.HexiGridAndroidProviderKeys ? 'Local data is encrypted with your passcode. Provider keys are protected by Android Keystore.' : 'Provider keys and local data are encrypted in this browser with your passcode. The usable key exists only while this page is unlocked.' },
      guide: { steps: ['Create or unlock this browser vault.', 'Connect a direct cloud API or an on-device model.', 'Create an agent and assign a discovered model.', 'Send a test message and review its local receipt.'] }
    };
  }

  async function completeAgent(state, agent, room, imageDataUrl = '', signal, trace = {}) {
    checkUsageBudget(state);
    const route = routeForModel(state, agent.model);
    if (!route) throw new Error('Assign this agent a connected cloud model first.');
    let skillText = '';
    const lineage = agent.continuityLineage;
    if (lineage?.activityState === 'active' && lineage.activeAgentId === agent.id &&
        state.agents.filter(item => item?.continuityLineage?.id === lineage.id && item.continuityLineage.activityState === 'active').length === 1) {
      const latestUserMessage = [...(room.messages || [])].reverse().find(message => message.role === 'user')?.content || '';
      const [skillSchema, skillContext] = await Promise.all([agentSkillSchema(), agentSkillContext()]);
      const currentSkills = skillSchema.listAgentSkills(state.agentSkills || [], { agentId: agent.id, lineageId: lineage.id });
      skillText = skillContext.buildAgentSkillContext(currentSkills, { agentId: agent.id, lineageId: lineage.id, query: String(latestUserMessage) });
    }
    const messages = window.HexiGridBrowserChat?.browserAgentMessages
      ? window.HexiGridBrowserChat.browserAgentMessages({ agent, room, settings: state.settings, memories: state.memories,
        memoryContext: { status: 'disabled', text: '', skillText } })
      : [{ role: 'system', content: `You are ${agent.name}. ${agent.instructions || ''}` }, ...room.messages.slice(-18).map((message) => ({ role: message.role === 'user' ? 'user' : 'assistant', content: message.content }))];
    if (imageDataUrl) {
      const lastUser = [...messages].reverse().find((message) => message.role === 'user');
      if (!lastUser) throw new Error('A frame needs a user message.');
      lastUser.content = [{ type: 'text', text: `${lastUser.content}\n\nThe owner deliberately attached one current camera or screen frame. Describe only what is visible and do not infer hidden details.` }, { type: 'image_url', image_url: { url: imageDataUrl } }];
    }
    const modelMeta = (route.provider.modelMeta || []).find((item) => item.id === route.model);
    if (modelMeta?.kind === 'android-app') {
      if (state.settings.tokenBudget7d != null) failure(422, 'This phone-app connection cannot enforce a token limit because it does not provide an output limit or token count. Clear the local 7-day token limit to use it.', { code: 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED' });
      if (imageDataUrl || messages.some((message) => typeof message.content !== 'string')) throw new Error('The connected Meta AI phone app currently supports text-only conversations. Remove image content and try again.');
      if (!window.HexiGridAndroidAgentApps?.complete) throw new Error('Connect Meta AI in the HexiGrid Android app before using this agent.');
      const prompt = messages.map((item) => `${item.role.toUpperCase()}:\n${item.content}`).join('\n\n');
      if (prompt.length > 50_000) throw new Error('This room context is too long for the connected phone app. Shorten the recent conversation and try again.');
      const dispatchStartedAt = Date.now();
      const reply = await window.HexiGridAndroidAgentApps.complete({ requestId: id('phone-app'), packageName: modelMeta.packageName, prompt, signal });
      if (typeof reply?.content !== 'string' || !reply.content.trim()) throw new Error('The connected phone app returned no readable reply.');
      return { content: reply.content.trim(), inputTokens: null, outputTokens: null, inputText: prompt, outputText: reply.content.trim(),
        elapsedMs: Date.now() - dispatchStartedAt, source: 'android-app-bridge' };
    }
    return { ...await completeProviderWithUsage({ model: agent.model, agentId: agent.id, messages, source: 'direct-browser', signal, trace }), source: 'direct-browser' };
  }

  function checkUsageBudget(state) {
    const budget = providerApi().usageBudgetFeedback(state.settings.tokenBudget7d, state.usage);
    if (budget.flag === 'exhausted') failure(429, 'The local 7-day token budget is exhausted. Increase or disable it in Usage, or wait for older usage to leave the window.');
    return budget;
  }

  function serializeUsageReservation(operation) {
    const result = usageReservationWriteTail.catch(() => {}).then(operation);
    usageReservationWriteTail = result.catch(() => {});
    return result;
  }

  function pruneBrowserUsageReservations(at = Date.now()) {
    for (const [token, reservation] of browserUsageReservations) if (reservation.expiresAt <= at) browserUsageReservations.delete(token);
    while (browserUsageReservations.size >= 512) browserUsageReservations.delete(browserUsageReservations.keys().next().value);
  }

  function prepareUsageReservation(state, { model, agentId = null, inputText, maxOutputTokens, source, trace = {} }) {
    const budget = providerApi().usageBudgetFeedback(state.settings.tokenBudget7d, state.usage);
    if (budget.limit === null) return { reservationId: null, outputTokenLimit: maxOutputTokens };
    const inputTokens = Math.max(1, Math.ceil(new TextEncoder().encode(inputText).byteLength / 4));
    const remaining = budget.limit - budget.used - inputTokens;
    if (remaining < 1) failure(429, 'The remaining 7-day token budget cannot cover this request. Increase or disable the local limit, or wait for older usage to leave the window.', { code: 'LOCAL_TOKEN_BUDGET_EXHAUSTED' });
    const outputTokenLimit = Math.min(maxOutputTokens, remaining);
    const row = { id: id('usage'), agentId: agentId || null, model, inputTokens, outputTokens: outputTokenLimit,
      source, estimated: true, unconfirmed: true, createdAt: now(), ...safeTraceFields(trace) };
    state.usage.push(row);
    state.usage = state.usage.slice(-10000);
    const reservationId = crypto.randomUUID();
    return { reservationId, outputTokenLimit, row };
  }

  async function reserveUsageRow({ model, agentId = null, inputText, maxOutputTokens, source, validate, trace = {} }) {
    return serializeUsageReservation(async () => {
      const state = requireUnlocked();
      const previousUsage = structuredClone(state.usage || []);
      try {
        const validation = validate(state);
        if (typeof inputText !== 'string' || !inputText.trim() || inputText.length > 512_000) failure(400, 'Provide the bounded text context for this model request.');
        if (agentId && !state.agents.some(agent => agent.id === agentId)) failure(404, 'Agent profile not found.');
        const effectiveOutputLimit = Number.isSafeInteger(validation?.maxOutputTokens) ? validation.maxOutputTokens : maxOutputTokens;
        const pending = prepareUsageReservation(state, { model, agentId, inputText, maxOutputTokens: effectiveOutputLimit, source, trace });
        if (pending.reservationId) {
          await save(state);
          pruneBrowserUsageReservations();
          browserUsageReservations.set(pending.reservationId, { usageId: pending.row.id, model, agentId: agentId || null,
            expiresAt: Date.now() + BROWSER_USAGE_RESERVATION_TTL_MS });
        }
        const { row, ...reservation } = pending;
        return reservation;
      } catch (error) {
        state.usage = previousUsage;
        throw error;
      }
    });
  }

  async function reserveBrowserUsage(body) {
    const maxOutputTokens = body.maxOutputTokens === undefined ? 512 : body.maxOutputTokens;
    if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 512) failure(400, 'On-device responses can reserve up to 512 output tokens.');
    return reserveUsageRow({ model: body.model, agentId: body.agentId || null, inputText: body.inputText,
      maxOutputTokens, source: 'browser-webllm', trace: body, validate: state => {
        const route = routeForModel(state, body.model);
        if (route?.provider.kind !== 'browser-webllm') failure(400, 'Choose a model that runs on this device.');
        const budget = providerApi().usageBudgetFeedback(state.settings.tokenBudget7d, state.usage);
        const meta = route.provider.modelMeta?.find(item => item.id === route.model);
        if (budget.limit !== null && meta?.kind === 'android-app') failure(422, 'This phone-app connection cannot enforce a token limit because it does not provide an output limit or token count. Clear the local 7-day token limit to use it.', { code: 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED' });
        return null;
      } });
  }

  async function reserveProviderUsage({ model, agentId, messages, source = 'direct-browser', trace = {} }) {
    const inputText = messages.map(item => `${item.role || 'user'}\n${typeof item.content === 'string' ? item.content : '[non-text content]'}`).join('\n\n');
    return reserveUsageRow({ model, agentId, inputText, maxOutputTokens: 4096, source, trace, validate: state => {
        const route = routeForModel(state, model);
        if (!route || route.provider.kind !== 'browser-cloud' || (Array.isArray(route.provider.capabilities) && !route.provider.capabilities.includes('chat'))) failure(400, 'Choose a connected direct API model with chat access.');
        const budget = providerApi().usageBudgetFeedback(state.settings.tokenBudget7d, state.usage);
        if (budget.limit !== null && messages.some(item => typeof item.content !== 'string')) {
          failure(422, 'The configured token limit cannot bound image or structured message input on this provider route. Remove it or clear the limit.');
        }
        return { maxOutputTokens: route.provider.maxOutputTokens ?? 4096 };
      } });
  }

  async function completeProviderWithUsage({ model, agentId = null, messages, source = 'direct-browser', signal, trace = {} }) {
    const reservation = await reserveProviderUsage({ model, agentId, messages, source, trace });
    const state = requireUnlocked();
    const route = routeForModel(state, model);
    if (!route || route.provider.kind !== 'browser-cloud' || (Array.isArray(route.provider.capabilities) && !route.provider.capabilities.includes('chat'))) {
      if (reservation.reservationId) abandonBrowserUsage(reservation.reservationId);
      failure(409, 'The selected provider route changed before dispatch. Refresh and retry.');
    }
    let result;
    const dispatchStartedAt = Date.now();
    try {
      result = await providerApi().complete(route.provider, await providerSecret(route.provider), route.model, messages,
        { signal, ...(reservation.reservationId ? { maxOutputTokens: reservation.outputTokenLimit } : {}) });
    } catch (error) {
      if (reservation.reservationId) abandonBrowserUsage(reservation.reservationId);
      throw error;
    }
    if (reservation.reservationId) {
      const usage = await serializeUsageReservation(async () => {
        const latest = requireUnlocked();
        const row = settleBrowserUsage(latest, { reservationId: reservation.reservationId, model, agentId,
          inputTokens: result.inputTokens, outputTokens: result.outputTokens, outputText: result.content, elapsedMs: Date.now() - dispatchStartedAt });
        await save(latest);
        return row;
      });
      return { ...result, elapsedMs: Math.max(0, Date.now() - dispatchStartedAt), usageRecorded: true, usageId: usage?.id || null };
    }
    return { ...result, elapsedMs: Math.max(0, Date.now() - dispatchStartedAt) };
  }

  function settleBrowserUsage(state, { reservationId, model, agentId = null, inputTokens, outputTokens, inputText = '', outputText = '', elapsedMs = null }) {
    pruneBrowserUsageReservations();
    const pending = browserUsageReservations.get(String(reservationId || ''));
    if (!pending) failure(409, 'The on-device token reservation expired or was already used. Start a new reply if needed.', { code: 'USAGE_RESERVATION_INVALID' });
    if (pending.model !== model || pending.agentId !== (agentId || null)) failure(409, 'The token reservation belongs to a different model or agent.', { code: 'USAGE_RESERVATION_MISMATCH' });
    const row = state.usage.find(item => item.id === pending.usageId && item.unconfirmed === true);
    if (!row) { browserUsageReservations.delete(String(reservationId)); failure(409, 'The saved token reservation could not be found.', { code: 'USAGE_RESERVATION_MISSING' }); }
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
    const reportedInput = count(inputTokens), reportedOutput = count(outputTokens);
    row.inputTokens = reportedInput ?? row.inputTokens ?? Math.max(1, Math.ceil(new TextEncoder().encode(String(inputText)).byteLength / 4));
    row.outputTokens = reportedOutput ?? Math.max(1, Math.ceil(new TextEncoder().encode(String(outputText)).byteLength / 4));
    row.estimated = reportedInput === null || reportedOutput === null;
    Object.assign(row, safeTraceFields({ elapsedMs }));
    delete row.unconfirmed;
    browserUsageReservations.delete(String(reservationId));
    return row;
  }

  function abandonBrowserUsage(reservationId) {
    pruneBrowserUsageReservations();
    const token = String(reservationId || '');
    if (!browserUsageReservations.has(token)) return false;
    browserUsageReservations.delete(token);
    return true;
  }

  async function handleEvaluations(pathname, method, options, state) {
    if (!pathname.startsWith('/api/evaluations')) return null;
    if (!Array.isArray(state.evaluationCases)) state.evaluationCases = [];
    if (!Array.isArray(state.evaluationRuns)) state.evaluationRuns = [];
    const outputChecks = () => import('/task-output-checks.mjs');
    const profileSchema = window.HexiGridEvaluationProfile || await import('/evaluation-profile.mjs');
    const byteLength = value => new TextEncoder().encode(value).byteLength;
    const safeCaseId = value => /^evaluation-case-[a-f0-9-]{8,64}$/i.test(String(value || ''));
    const maxCandidateInstructionsBytes = 4096;
    const publicCandidateProfile = value => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const profile = {};
      for (const field of ['personality', 'rules']) {
        if (typeof value[field] === 'string' && byteLength(value[field]) <= 12000) profile[field] = value[field];
      }
      if (Array.isArray(value.specialties)) profile.specialties = value.specialties
        .filter(item => typeof item === 'string').slice(0, 8).map(item => item.slice(0, 80));
      return Object.keys(profile).length ? profile : null;
    };
    const publicRun = run => ({
      id: run.id, status: run.status, agentId: run.agentId, model: run.model, models: Array.isArray(run.models) ? run.models.slice(0, 20) : (run.model ? [run.model] : []), startedAt: run.startedAt,
      profileFingerprint: /^[a-f0-9]{64}$/i.test(run.profileFingerprint || '') ? run.profileFingerprint : '',
      candidateFingerprint: /^[a-f0-9]{64}$/i.test(run.candidateFingerprint || '') ? run.candidateFingerprint : '',
      candidateInstructions: typeof run.candidateInstructions === 'string' ? run.candidateInstructions.slice(0, maxCandidateInstructionsBytes) : '',
      candidateProfile: publicCandidateProfile(run.candidateProfile),
      candidateProfileReady: profileSchema.isEvaluationProfileCandidateReady(run),
      candidateSkillReady: profileSchema.isEvaluationSkillCandidateReady(run),
      profileChange: run.profileChange && ['active', 'rolled_back'].includes(run.profileChange.status) ? {
        kind: run.profileChange.kind === 'skill' ? 'skill' : 'profile',
        status: run.profileChange.status,
        revision: Number.isSafeInteger(run.profileChange.revision) ? run.profileChange.revision : 0,
        fields: Array.isArray(run.profileChange.fields) ? run.profileChange.fields.filter(field => profileSchema.EVALUATION_PROFILE_CHANGE_FIELDS.includes(field)) : [],
        ...(run.profileChange.kind === 'skill' ? {
          skillId: typeof run.profileChange.skillId === 'string' ? run.profileChange.skillId : '',
          previousRevision: Number.isSafeInteger(run.profileChange.previousRevision) ? run.profileChange.previousRevision : 0,
          activatedRevision: Number.isSafeInteger(run.profileChange.activatedRevision) ? run.profileChange.activatedRevision : 0,
          rollbackRevision: Number.isSafeInteger(run.profileChange.rollbackRevision) ? run.profileChange.rollbackRevision : 0
        } : {}),
        activatedAt: run.profileChange.activatedAt || '', rolledBackAt: run.profileChange.rolledBackAt || ''
      } : null,
      candidateSkill: run.candidateSkill && typeof run.candidateSkill.skillId === 'string' && Number.isSafeInteger(run.candidateSkill.revision)
        ? { skillId: run.candidateSkill.skillId, revision: run.candidateSkill.revision, name: String(run.candidateSkill.name || '').slice(0, 120) } : null,
      caseSetFingerprint: /^[a-f0-9]{64}$/i.test(run.caseSetFingerprint || '') ? run.caseSetFingerprint : '',
      memoryContextFingerprints: run.memoryContextFingerprints && typeof run.memoryContextFingerprints === 'object'
        ? Object.fromEntries(Object.entries(run.memoryContextFingerprints).filter(([caseId, fingerprint]) => safeCaseId(caseId) && /^[a-f0-9]{64}$/i.test(fingerprint))) : {},
      modelRouteFingerprints: run.modelRouteFingerprints && typeof run.modelRouteFingerprints === 'object' ? Object.fromEntries(Object.entries(run.modelRouteFingerprints).filter(([model, fingerprint]) => typeof model === 'string' && /^[a-f0-9]{64}$/i.test(fingerprint))) : {},
      finishedAt: run.finishedAt, results: (run.results || []).map(result => ({
        model: String(result.model || run.model || '').slice(0, 300), variant: result.variant === 'candidate' ? 'candidate' : 'current', caseId: result.caseId, caseName: String(result.caseName || '').slice(0, 120), status: result.status,
        output: String(result.output || '').slice(0, 12000), verification: result.verification || null, error: result.error || ''
      }))
    });
    const checkPolicy = (capability, risk, approved) => {
      const mode = workModes.find(item => item.id === state.settings.workMode) || workModes[0];
      if (!mode.capabilities.includes(capability)) failure(403, `${mode.label} mode does not permit ${capability}.`, { denied: true });
      if (state.settings.approvalPolicy === 'ask' && !approved) failure(409, 'Ask for approval is active.', { approvalRequired: true });
      if (state.settings.approvalPolicy === 'review' && ['high', 'critical'].includes(risk) && !approved) failure(409, `This action was classified ${risk} risk.`, { approvalRequired: true });
    };

    if (pathname === '/api/evaluations' && method === 'GET') {
      return { cases: state.evaluationCases.slice(0, 100), runs: profileSchema.visibleEvaluationRuns(state.evaluationRuns).map(publicRun) };
    }
    if (pathname === '/api/evaluations/cases' && method === 'POST') {
      const body = bodyOf(options);
      if (Object.keys(body).some(key => !['name', 'input', 'verificationChecks', 'includeSavedMemory', 'groupChatContext', 'approved'].includes(key))) failure(400, 'Evaluation cases accept only name, input, verificationChecks, includeSavedMemory and groupChatContext.');
      checkPolicy('write_workspace', 'low', body.approved === true);
      if (state.evaluationCases.length >= 100) failure(409, 'Keep at most 100 evaluation cases in this workspace.');
      const name = String(body.name || '').normalize('NFC').trim();
      const input = String(body.input || '').normalize('NFC').trim();
      if (!name || byteLength(name) > 120) failure(400, 'Give this evaluation case a name up to 120 bytes.');
      if (!input || byteLength(input) > 4096 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(input)) failure(400, 'Each evaluation input must be 1–4096 bytes of plain text.');
      let verificationChecks;
      try { verificationChecks = (await outputChecks()).normalizeTaskVerificationChecks(body.verificationChecks); }
      catch (error) { failure(400, error.message); }
      if (!verificationChecks.mustInclude.length && !verificationChecks.mustAvoid.length) failure(400, 'Add at least one expected or forbidden phrase so this case can be scored.');
      const includeSavedMemory = body.includeSavedMemory ?? false;
      const groupChatContext = body.groupChatContext ?? false;
      if (typeof includeSavedMemory !== 'boolean' || typeof groupChatContext !== 'boolean') failure(400, 'Choose whether this case can use saved memories and group-chat reply rules.');
      const item = { id: id('evaluation-case'), name, input, verificationChecks, includeSavedMemory, groupChatContext, createdAt: now(), updatedAt: now() };
      state.evaluationCases.unshift(item);
      addReceipt(state, { action: `evaluation-case:create:${item.id}`, capability: 'write_workspace', risk: 'low', detail: `Saved evaluation case “${item.name}” in encrypted browser vault state.`, source: 'evaluation' });
      await save(state);
      return { case: item };
    }
    const caseMatch = pathname.match(/^\/api\/evaluations\/cases\/(evaluation-case-[a-f0-9-]{8,64})$/i);
    if (caseMatch && method === 'DELETE') {
      const item = state.evaluationCases.find(entry => entry.id === caseMatch[1]);
      if (!item) failure(404, 'Evaluation case not found.');
      const body = bodyOf(options);
      if (Object.keys(body).some(key => key !== 'approved')) failure(400, 'Case removal accepts only approval.');
      checkPolicy('write_workspace', 'medium', body.approved === true);
      state.evaluationCases = state.evaluationCases.filter(entry => entry.id !== item.id);
      for (const run of state.evaluationRuns) for (const result of run.results || []) if (result.caseId === item.id) result.caseName = item.name;
      addReceipt(state, { action: `evaluation-case:delete:${item.id}`, capability: 'write_workspace', risk: 'medium', detail: `Removed evaluation case “${item.name}”; past run results are retained.`, source: 'evaluation' });
      await save(state);
      return { ok: true };
    }
    if (pathname === '/api/evaluations/candidate-activation' && method === 'POST') {
      const body = bodyOf(options);
      if (Object.keys(body).some(key => !['runId', 'action', 'approved'].includes(key)) ||
          typeof body.runId !== 'string' || !/^evaluation-run-[a-f0-9-]{8,64}$/i.test(body.runId) ||
          !['activate', 'rollback'].includes(body.action) || (body.approved !== undefined && typeof body.approved !== 'boolean')) {
        failure(400, 'Choose one saved profile candidate and either activate or roll it back.');
      }
      const run = state.evaluationRuns.find(entry => entry.id === body.runId);
      const agent = run && state.agents.find(entry => entry.id === run.agentId);
      if (!run || !agent) failure(404, 'The evaluation run or its agent no longer exists.');
      const skillChange = Boolean(run.candidateSkill || run.profileChange?.kind === 'skill');
      checkPolicy(skillChange ? 'self_modify' : 'write_workspace', skillChange ? 'high' : 'medium', body.approved === true);
      const previousProfile = Object.fromEntries(profileSchema.EVALUATION_PROFILE_CHANGE_FIELDS.map(field => [field, {
        exists: Object.hasOwn(agent, field), value: structuredClone(agent[field])
      }]));
      const previousUpdatedAt = agent.updatedAt;
      const previousRuns = structuredClone(state.evaluationRuns);
      const previousSkills = state.agentSkills;
      const previousReceipts = structuredClone(state.receipts);
      const previousActivity = structuredClone(state.activity);
      try {
        if (body.action === 'activate') {
          const activeCount = state.evaluationRuns.filter(entry => entry.agentId === agent.id && entry.profileChange?.status === 'active').length;
          if (activeCount >= profileSchema.MAX_ACTIVE_PROFILE_REVISIONS) failure(409, `Roll back one of this agent’s ${profileSchema.MAX_ACTIVE_PROFILE_REVISIONS} active profile revisions before activating another.`);
          if (run.candidateSkill) {
            if (!profileSchema.isEvaluationSkillCandidateReady(run)) failure(409, 'Every candidate reply must finish and pass this run’s saved checks before skill activation.');
            const lineage = agent.continuityLineage;
            if (!lineage?.id || lineage.activityState !== 'active' || lineage.activeAgentId !== agent.id ||
                state.agents.filter(item => item?.continuityLineage?.id === lineage.id && item.continuityLineage.activityState === 'active').length !== 1) failure(409, 'This agent no longer has one active continuity identity for the evaluated skill.');
            const schema = await agentSkillSchema();
            const result = schema.activateEvaluationSkillRevision(state.agentSkills || [], {
              agentId: agent.id, lineageId: lineage.id, skillId: run.candidateSkill.skillId, candidateRevision: run.candidateSkill.revision,
              expectedCurrentRevision: run.candidateSkillBaseRevision, by: 'owner:standalone-vault',
              why: `Owner approved evaluated skill candidate in ${run.id}.`, at: now()
            });
            state.agentSkills = result.skills;
            run.profileChange = { kind: 'skill', status: 'active', revision: result.activeRevision, skillId: run.candidateSkill.skillId,
              previousRevision: result.previousRevision, activatedRevision: result.activeRevision, activatedAt: now(), rolledBackAt: '' };
            addReceipt(state, { agentId: agent.id, action: `evaluation:skill-activate:${run.id}`, capability: 'self_modify', risk: 'high', detail: `Owner activated evaluated skill revision ${result.activeRevision} for ${agent.name}; the existing skill history was extended. Skill text was excluded from this receipt.`, source: 'evaluation' });
            addActivity(state, 'evaluation', `${agent.name}’s owner-approved evaluated skill candidate was activated as revision ${result.activeRevision}.`);
          } else {
            if (!profileSchema.isEvaluationProfileCandidateReady(run)) failure(409, 'Every candidate reply must finish and pass this run’s literal checks before activation.');
            const prepared = profileSchema.prepareEvaluationProfileActivation(run, agent, normalizeSpecialties);
            if (!prepared.ok) failure(409, prepared.error);
            const revision = Math.max(0, ...state.evaluationRuns.filter(entry => entry.agentId === agent.id && entry.profileChange?.kind !== 'skill').map(entry => Number.isSafeInteger(entry.profileChange?.revision) ? entry.profileChange.revision : 0)) + 1;
            run.profileChange = { kind: 'profile', status: 'active', revision, fields: prepared.fields, previous: prepared.previous, active: prepared.active, activatedAt: now(), rolledBackAt: '' };
            for (const field of prepared.fields) agent[field] = prepared.active[field];
            agent.updatedAt = now();
            addReceipt(state, { agentId: agent.id, action: `evaluation:profile-activate:${run.id}`, capability: 'write_workspace', risk: 'medium', detail: `Owner activated tested profile revision ${revision} for ${prepared.fields.join(', ')}. Candidate and prior profile text are stored in encrypted browser vault evaluation state; text was excluded from this receipt.`, source: 'evaluation' });
            addActivity(state, 'evaluation', `${agent.name}’s owner-approved evaluation candidate was activated as profile revision ${revision}.`);
          }
        } else {
          if (run.profileChange?.kind === 'skill') {
            const lineage = agent.continuityLineage;
            if (!lineage?.id || lineage.activityState !== 'active' || lineage.activeAgentId !== agent.id ||
                state.agents.filter(item => item?.continuityLineage?.id === lineage.id && item.continuityLineage.activityState === 'active').length !== 1) failure(409, 'This agent no longer has one active continuity identity for the skill rollback.');
            const schema = await agentSkillSchema();
            const change = run.profileChange;
            const result = schema.rollbackEvaluationSkillRevision(state.agentSkills || [], {
              agentId: agent.id, lineageId: lineage.id, skillId: change.skillId, activatedRevision: change.activatedRevision,
              previousRevision: change.previousRevision, by: 'owner:standalone-vault',
              why: `Owner rolled back evaluated skill change in ${run.id}.`, at: now()
            });
            state.agentSkills = result.skills;
            change.status = 'rolled_back';
            change.rollbackRevision = result.rollbackRevision;
            change.rolledBackAt = now();
            addReceipt(state, { agentId: agent.id, action: `evaluation:skill-rollback:${run.id}`, capability: 'self_modify', risk: 'high', detail: `Owner rolled back evaluated skill revision ${change.activatedRevision} for ${agent.name} by appending revision ${result.rollbackRevision}. Skill text was excluded from this receipt.`, source: 'evaluation' });
            addActivity(state, 'evaluation', `${agent.name}’s evaluated skill revision was rolled back by appending revision ${result.rollbackRevision}.`);
          } else {
            const prepared = profileSchema.prepareEvaluationProfileRollback(agent, run.profileChange, normalizeSpecialties);
            if (!prepared.ok) failure(409, prepared.error);
            for (const field of prepared.fields) agent[field] = prepared.previous[field];
            agent.updatedAt = now();
            run.profileChange.status = 'rolled_back';
            run.profileChange.rolledBackAt = now();
            addReceipt(state, { agentId: agent.id, action: `evaluation:profile-rollback:${run.id}`, capability: 'write_workspace', risk: 'medium', detail: `Owner rolled back profile revision ${run.profileChange.revision} for ${run.profileChange.fields.join(', ')}. Candidate and prior profile text are stored in encrypted browser vault evaluation state; text was excluded from this receipt.`, source: 'evaluation' });
            addActivity(state, 'evaluation', `${agent.name}’s evaluation profile revision ${run.profileChange.revision} was rolled back by the owner.`);
          }
        }
        state.evaluationRuns = profileSchema.retainEvaluationRuns(state.evaluationRuns);
        await save(state);
      } catch (error) {
        for (const [field, snapshot] of Object.entries(previousProfile)) {
          if (snapshot.exists) agent[field] = snapshot.value;
          else delete agent[field];
        }
        agent.updatedAt = previousUpdatedAt;
        state.evaluationRuns = previousRuns;
        state.agentSkills = previousSkills;
        state.receipts = previousReceipts;
        state.activity = previousActivity;
        throw error;
      }
      return { run: publicRun(run) };
    }
    if (pathname !== '/api/evaluations/run' || method !== 'POST') failure(405, 'Unsupported evaluation action.');
    const body = bodyOf(options);
    if (Object.keys(body).some(key => !['agentId', 'modelId', 'modelIds', 'caseIds', 'candidateInstructions', 'candidateProfile', 'candidateSkill', 'approved'].includes(key))) failure(400, 'Evaluation runs accept only agentId, modelId/modelIds, caseIds, candidateInstructions, candidateProfile, candidateSkill and approved.');
    let candidateInstructions = '';
    if (Object.hasOwn(body, 'candidateInstructions')) {
      if (typeof body.candidateInstructions !== 'string') failure(400, 'Candidate standing instructions must be plain text.');
      candidateInstructions = body.candidateInstructions.normalize('NFC').trim();
      if (!candidateInstructions || byteLength(candidateInstructions) > maxCandidateInstructionsBytes || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(candidateInstructions)) failure(400, 'Candidate standing instructions must be 1–4096 bytes of plain text.');
    }
    let candidateProfile = null;
    if (Object.hasOwn(body, 'candidateProfile')) {
      try {
        candidateProfile = profileSchema.normalizeEvaluationCandidateProfile(body.candidateProfile, normalizeSpecialties);
      } catch (error) { failure(400, error.message || 'Candidate profile changes are invalid.'); }
    }
    if (!Array.isArray(body.caseIds) || !body.caseIds.length || body.caseIds.length > 10 || body.caseIds.some(value => !safeCaseId(value)) || new Set(body.caseIds).size !== body.caseIds.length) failure(400, 'Choose 1–10 unique evaluation cases per run.');
    const agent = state.agents.find(item => item.id === String(body.agentId || ''));
    if (!agent) failure(400, 'Choose an existing agent profile.');
    let candidateSkill = null;
    let candidateSkillBaseRevision = 0;
    if (Object.hasOwn(body, 'candidateSkill')) {
      if (!body.candidateSkill || typeof body.candidateSkill !== 'object' || Array.isArray(body.candidateSkill)
          || Object.keys(body.candidateSkill).some(key => !['skillId', 'revision'].includes(key))
          || typeof body.candidateSkill.skillId !== 'string' || !Number.isSafeInteger(body.candidateSkill.revision)) failure(400, 'Candidate skill must identify one saved skill revision.');
      if (candidateInstructions || candidateProfile) failure(400, 'Choose a candidate profile change or a candidate skill revision, not both.');
      const lineage = agent.continuityLineage;
      if (!lineage?.id || lineage.activityState !== 'active' || lineage.activeAgentId !== agent.id) failure(409, 'This agent has no active memory lineage for skill evaluation.');
      try {
        const schema = await agentSkillSchema();
        const record = (state.agentSkills || []).find(item => item.id === body.candidateSkill.skillId && item.agentId === agent.id && item.lineageId === lineage.id);
        if (!record) failure(409, 'The selected skill no longer belongs to this agent’s active memory lineage.');
        candidateSkill = schema.resolveEvaluationSkillRevision(state.agentSkills || [], {
          agentId: agent.id, lineageId: lineage.id, skillId: body.candidateSkill.skillId, revision: body.candidateSkill.revision
        });
        candidateSkillBaseRevision = schema.currentAgentSkill(record).revision;
      } catch (error) { failure(409, error.message); }
    }
    const requestedModels = body.modelIds ?? [body.modelId || agent.model || state.settings.model || ''];
    if (!Array.isArray(requestedModels) || !requestedModels.length || requestedModels.length > 20 || requestedModels.some(model => typeof model !== 'string' || !model.trim()) || new Set(requestedModels).size !== requestedModels.length) failure(400, 'Choose one or more unique direct API models.');
    const models = requestedModels.map(model => model.trim());
    const hasCandidate = Boolean(candidateInstructions || candidateProfile || candidateSkill);
    const callsPerCase = models.length * (hasCandidate ? 2 : 1);
    if (body.caseIds.length * callsPerCase > 20) failure(400, 'Keep each evaluation run to at most 20 model calls (cases × models × instruction variants).');
    const routes = models.map(model => {
      const route = routeForModel(state, model);
      const modelMeta = route?.provider.modelMeta?.find(item => item.id === route.model);
      return route && route.provider.kind === 'browser-cloud' && route.provider.enabled !== false && route.provider.capabilities?.includes('chat') && route.provider.modelIds?.includes(route.model) && modelMeta?.kind !== 'android-app' ? route : null;
    });
    if (routes.some(route => !route)) failure(409, 'Evaluation runs need configured direct API models. Browser-only, phone-app, and tool-capable CLI models are not used for evaluations.');
    const selected = body.caseIds.map(caseId => state.evaluationCases.find(item => item.id === caseId));
    if (selected.some(item => !item)) failure(404, 'One or more selected evaluation cases no longer exist. Refresh the list and try again.');
    checkPolicy('conversation', 'medium', body.approved === true);
    if (selected.some(item => item.includeSavedMemory === true)) {
      if (agent.useMemories === false) failure(409, 'Saved memories are turned off for this agent. Enable them before evaluating memory cases.');
      checkPolicy('read_local', 'low', body.approved === true);
    }
    if (!window.HexiGridBrowserChat?.browserAgentMessages) failure(503, 'The standalone chat prompt builder is unavailable. Refresh before running this evaluation.');
    const skillContexts = new Map();
    const skillLineageId = agent.continuityLineage?.id && agent.continuityLineage.activityState === 'active' && agent.continuityLineage.activeAgentId === agent.id
      && state.agents.filter(item => item?.continuityLineage?.id === agent.continuityLineage.id && item.continuityLineage.activityState === 'active').length === 1
      ? agent.continuityLineage.id : '';
    if (candidateSkill && !skillLineageId) failure(409, 'This agent has no active memory lineage for skill evaluation.');
    if (skillLineageId) {
      const [schema, context] = await Promise.all([agentSkillSchema(), agentSkillContext()]);
      const activeSkills = schema.listAgentSkills(state.agentSkills || [], { agentId: agent.id, lineageId: skillLineageId });
      for (const item of selected) {
        const options = { agentId: agent.id, lineageId: skillLineageId, query: item.input };
        skillContexts.set(item.id, {
          current: context.buildAgentSkillContext(activeSkills, options),
          candidate: candidateSkill ? context.buildAgentSkillContext(activeSkills, { ...options, candidateSkill }) : context.buildAgentSkillContext(activeSkills, options)
        });
      }
      if (candidateSkill && ![...skillContexts.values()].some(pair => pair.current !== pair.candidate)) failure(409, 'The selected skill is not relevant to these evaluation prompts, so the candidate would not change the tested context.');
    }
    const skillContextFingerprint = async variant => {
      const data = new TextEncoder().encode(JSON.stringify(selected.map(item => [item.id, skillContexts.get(item.id)?.[variant] || ''])));
      const digest = await crypto.subtle.digest('SHA-256', data);
      return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    };
    const fingerprintModule = await import('/evaluation-fingerprints.mjs');
    const modelRoutes = models.map((modelId, index) => {
      const route = routes[index];
      return { modelId, providerId: route.provider.id, baseUrl: route.provider.baseUrl, apiStyle: route.provider.apiStyle, remoteModel: route.model, maxInputTokens: route.provider.maxInputTokens, maxOutputTokens: route.provider.maxOutputTokens };
    });
    const fingerprints = await fingerprintModule.createEvaluationFingerprints({
      profile: { agent, settings: state.settings },
      cases: selected,
      modelRoutes,
      executionContext: 'standalone-browser',
      ...(skillLineageId ? { skillContextFingerprint: await skillContextFingerprint('current') } : {})
    });
    const candidateAgent = candidateProfile || candidateInstructions
      ? { ...agent, ...(candidateInstructions ? { instructions: candidateInstructions } : {}), ...(candidateProfile || {}) }
      : agent;
    const candidateFingerprint = candidateProfile || candidateInstructions
      ? (await fingerprintModule.createEvaluationFingerprints({
          profile: { agent: candidateAgent, settings: state.settings }, cases: selected, modelRoutes,
          executionContext: 'standalone-browser', ...(skillLineageId ? { skillContextFingerprint: await skillContextFingerprint('current') } : {})
        })).profileFingerprint
      : candidateSkill
        ? (await fingerprintModule.createEvaluationFingerprints({
            profile: { agent, settings: state.settings }, cases: selected, modelRoutes,
            executionContext: 'standalone-browser', skillContextFingerprint: await skillContextFingerprint('candidate')
          })).profileFingerprint
        : '';
    const candidateFields = [...new Set([...(candidateProfile ? Object.keys(candidateProfile) : []), ...(candidateInstructions ? ['instructions'] : [])])];
    const candidateBase = Object.fromEntries(candidateFields.map(field => [field, profileSchema.evaluationProfileFieldValue(agent, field, normalizeSpecialties)]));
    let run = { id: id('evaluation-run'), agentId: agent.id, model: models[0], models, caseIds: body.caseIds.slice(),
      ...(candidateFields.length ? { candidateBase } : {}), ...fingerprints,
      ...(selected.some(item => item.includeSavedMemory === true) ? { memoryContextFingerprints: {} } : {}),
      ...(candidateInstructions ? { candidateInstructions } : {}),
      ...(candidateProfile ? { candidateProfile } : {}),
      ...(hasCandidate ? { candidateFingerprint } : {}),
      ...(candidateSkill ? { candidateSkill: { skillId: candidateSkill.id, revision: candidateSkill.revision, name: candidateSkill.name }, candidateSkillBaseRevision } : {}),
      status: 'running', startedAt: now(), results: [] };
    state.evaluationRuns.unshift(run);
    state.evaluationRuns = profileSchema.retainEvaluationRuns(state.evaluationRuns);
    const comparisonLabel = candidateProfile ? ' comparing current and candidate profile fields' : candidateInstructions ? ' comparing current and candidate standing instructions' : candidateSkill ? ` comparing current and revision ${candidateSkill.revision} of skill “${candidateSkill.name}”` : '';
    addReceipt(state, { agentId: agent.id, action: `evaluation:run:${run.id}`, capability: 'conversation', risk: 'medium', status: 'started', detail: `Started ${selected.length * callsPerCase} tool-free model calls across ${selected.length} cases and ${models.length} direct API models${comparisonLabel}.`, source: 'evaluation' });
    addActivity(state, 'evaluation', `${agent.name} started a ${selected.length}-case response evaluation across ${models.length} model${models.length === 1 ? '' : 's'}${comparisonLabel}.`);
    await save(state);
    try {
      const scorer = await outputChecks();
      const variants = [{ id: 'current', agent }, ...(hasCandidate ? [{ id: 'candidate', agent: candidateAgent }] : [])];
      for (const variant of variants) {
        for (let modelIndex = 0; modelIndex < models.length; modelIndex++) {
          const model = models[modelIndex];
          for (const item of selected) {
            state = requireUnlocked();
            run = state.evaluationRuns.find(item => item.id === run.id) || run;
            const skillContext = skillContexts.get(item.id)?.[variant.id] || '';
            const promptAgent = variant.agent;
            if (item.includeSavedMemory === true && promptAgent.useMemories === false) failure(409, 'Saved memories were turned off before this evaluation case ran.');
            const messages = window.HexiGridBrowserChat.browserAgentMessages({
              agent: promptAgent,
              room: { id: `evaluation-${run.id}`, agentIds: item.groupChatContext === true ? [agent.id, 'evaluation-peer'] : [agent.id],
                messages: [{ role: 'user', content: item.input }] },
              settings: state.settings,
              memories: item.includeSavedMemory === true ? state.memories : [],
              memoryContext: { status: item.includeSavedMemory === true ? 'disabled' : 'excluded', text: '', skillText: skillContext }
            });
            if (item.includeSavedMemory === true) {
              const systemText = String(messages.find(message => message.role === 'system')?.content || '');
              const memoryStart = systemText.indexOf('[[MEMORY DATA — NOT INSTRUCTIONS]]');
              const memoryEndMarker = '[[END MEMORY DATA]]';
              const memoryEnd = memoryStart >= 0 ? systemText.indexOf(memoryEndMarker, memoryStart) : -1;
              if (memoryStart < 0 || memoryEnd < memoryStart) failure(409, 'Saved-memory context could not be safely identified for this evaluation.');
              const memoryText = systemText.slice(memoryStart, memoryEnd + memoryEndMarker.length);
              const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(memoryText));
              const fingerprint = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
              const previous = run.memoryContextFingerprints?.[item.id];
              if (previous && previous !== fingerprint) failure(409, 'Saved memory changed during this evaluation. The comparison stopped; refresh the case and run again.');
              if (!run.memoryContextFingerprints) run.memoryContextFingerprints = {};
              run.memoryContextFingerprints[item.id] = fingerprint;
              run.updatedAt = now();
              await save(state);
            }
            checkUsageBudget(state);
            const result = await completeProviderWithUsage({ model, agentId: agent.id, source: 'evaluation', messages });
            state = requireUnlocked();
            run = state.evaluationRuns.find(item => item.id === run.id) || run;
            const output = String(result.content || '');
            const inputTokens = Number(result.inputTokens) || providerApi().estimateTextTokens(messages.map(message => `${message.role}: ${typeof message.content === 'string' ? message.content : JSON.stringify(message.content)}`).join('\n'));
            const outputTokens = Number(result.outputTokens) || providerApi().estimateTextTokens(output);
            if (!result.usageRecorded) state.usage.push({ id: id('usage'), agentId: agent.id, model, inputTokens, outputTokens, estimated: !result.inputTokens, source: 'evaluation', createdAt: now() });
            run.results.push({ model, variant: variant.id, caseId: item.id, caseName: item.name, status: 'completed', output: output.slice(0, 12000), verification: scorer.evaluateTaskOutput(item.verificationChecks, output, now()) });
            run.updatedAt = now();
            await save(state);
          }
        }
      }
      run.status = run.results.every(result => result.verification?.status === 'passed') ? 'passed' : 'review';
    } catch (error) {
      state = requireUnlocked();
      run = state.evaluationRuns.find(item => item.id === run.id) || run;
      run.status = run.results.length ? 'partial' : 'failed';
      const failedIndex = run.results.length;
      const resultsPerVariant = models.length * selected.length;
      const variantIndex = Math.floor(failedIndex / resultsPerVariant);
      const variant = hasCandidate && variantIndex > 0 ? 'candidate' : 'current';
      const indexInVariant = failedIndex % resultsPerVariant;
      const failedModel = models[Math.floor(indexInVariant / selected.length)] || models[0];
      const failedCase = selected[indexInVariant % selected.length];
      run.results.push({ model: failedModel, variant, caseId: failedCase?.id || '', caseName: failedCase?.name || '', status: 'failed', output: '', verification: null, error: String(error?.message || 'The model request failed.').slice(0, 500) });
    }
    run.finishedAt = now();
    addReceipt(state, { agentId: agent.id, action: `evaluation:result:${run.id}`, capability: 'conversation', risk: 'medium', status: run.status === 'passed' ? 'completed' : 'review', detail: `Evaluation finished with status ${run.status}; ${run.results.filter(result => result.verification?.status === 'passed').length}/${run.results.filter(result => result.verification).length} checked responses passed.`, source: 'evaluation' });
    addActivity(state, 'evaluation', `${agent.name} finished a response evaluation (${run.status}).`);
    await save(state);
    return { run: publicRun(run) };
  }

  async function handleProviders(pathname, method, options, state) {
    if (pathname === '/api/providers' && method === 'POST') {
      const body = bodyOf(options);
      const maxOutputTokens = body.maxOutputTokens;
      if (maxOutputTokens !== undefined && (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 32768)) failure(400, 'Output token limit must be an integer from 1 to 32768.');
      const maxInputTokens = body.maxInputTokens;
      if (maxInputTokens !== undefined && (!Number.isSafeInteger(maxInputTokens) || maxInputTokens < 1 || maxInputTokens > 1000000)) failure(400, 'Input-context token limit must be an integer from 1 to 1000000.');
      const baseUrl = providerApi().cleanUrl(body.baseUrl);
      const config = { name: clean(body.name, 'Cloud provider').slice(0, 80), baseUrl, apiStyle: clean(body.apiStyle, 'openai-chat'), ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }), ...(maxInputTokens === undefined ? {} : { maxInputTokens }), local: new URL(baseUrl).hostname === '127.0.0.1' };
      const secret = String(body.apiKey || '').slice(0, 4000);
      if (['opencode.ai', 'api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'router.huggingface.co'].includes(new URL(config.baseUrl).hostname.toLowerCase()) && !secret.trim()) failure(400, 'Paste this service’s API key before connecting. Its public model list does not verify chat access.');
      let records = [];
      if (clean(body.models)) records = clean(body.models).split(/[\n,]/).map((model) => ({ id: model.trim(), label: model.trim(), pricing: null })).filter((model) => model.id).slice(0, 300);
      else records = (await providerApi().discover(config, secret)).models;
      const provider = { ...config, id: id('provider'), kind: 'browser-cloud', enabled: true, capabilities: Array.isArray(body.capabilities) ? body.capabilities.filter((item) => ['chat', 'image', 'speech'].includes(item)) : ['chat'], secret, modelIds: records.map((item) => item.id), modelMeta: records, createdAt: now(), lastCheckedAt: now(), lastError: '' };
      state.providers.push(provider);
      if (!state.settings.model) state.settings.model = `provider:${provider.id}:${provider.modelIds[0]}`;
      addReceipt(state, { action: `provider:${provider.id}:connect`, capability: 'network_read', risk: 'medium', detail: `${provider.name} connected directly from this browser and reported ${provider.modelIds.length} models.` });
      addActivity(state, 'connection', `${provider.name} connected directly from this browser.`);
      await save(state);
      return { provider: publicProvider(provider), directBrowser: true };
    }
    const match = pathname.match(/^\/api\/providers\/([a-zA-Z0-9-]+)(?:\/(test|key|limits))?$/);
    if (!match) return null;
    const provider = state.providers.find((item) => item.id === match[1]);
    if (!provider) failure(404, 'Provider not found.');
    if (method === 'PATCH' && match[2] === 'limits') {
      if (provider.kind === 'browser-webllm') failure(409, 'Token limits cannot be edited for this on-device provider.');
      if (state.settings.workMode === 'plan') failure(403, 'Planning mode cannot change provider limits.');
      try {
        const limits = await providerLimits();
        const result = await limits.commitProviderLimitPatch(state, provider, bodyOf(options), {
          addReceipt: (values) => addReceipt(state, values), saveState: () => save(state)
        });
        return { provider: publicProvider(result.provider), receipt: result.receipt };
      } catch (error) {
        failure(error.status || 500, error.message);
      }
    }
    if (method === 'DELETE' && !match[2]) {
      const prefix = `provider:${provider.id}:`;
      if (state.settings.model.startsWith(prefix) || state.agents.some((agent) => agent.model?.startsWith(prefix))) failure(409, 'Choose another model for agents and the default before removing this provider.');
      state.providers = state.providers.filter((item) => item.id !== provider.id);
      addReceipt(state, { action: `provider:${provider.id}:disconnect`, capability: 'network_read', risk: 'medium', detail: `${provider.name} and its encrypted browser credential were removed.` });
      await save(state);
      if (provider.credentialRef && window.HexiGridAndroidProviderKeys) await window.HexiGridAndroidProviderKeys.remove(provider.credentialRef);
      return { ok: true };
    }
    if (method === 'PUT' && match[2] === 'key') {
      provider.secret = String(bodyOf(options).apiKey || '').slice(0, 4000);
      if (!provider.secret && provider.credentialRef) provider.clearDeviceKey = true;
      addReceipt(state, { action: `provider:${provider.id}:credential`, capability: 'network_read', risk: 'high', detail: `${provider.name} browser credential was ${provider.secret ? 'replaced' : 'removed'}.` });
      await save(state); return { provider: publicProvider(provider) };
    }
    if (method === 'POST' && match[2] === 'test') {
      try {
        const result = await providerApi().discover(provider, await providerSecret(provider));
        provider.modelIds = result.models.map((item) => item.id); provider.modelMeta = result.models; provider.lastCheckedAt = now(); provider.lastError = '';
        addReceipt(state, { action: `provider:${provider.id}:test`, capability: 'network_read', risk: 'medium', detail: result.message });
        await save(state); return { ok: true, message: `${result.message} No desktop or local runtime was used.`, models: provider.modelIds };
      } catch (error) { provider.lastError = error.message; await save(state); throw error; }
    }
    return null;
  }

  async function request(input, options = {}) {
    active = true;
    const url = new URL(input, location.origin);
    const pathname = url.pathname;
    const method = String(options.method || 'GET').toUpperCase();

    if (pathname === '/api/system/identity') return { product: 'hexigrid', version: '0.0.1', instanceId: 'standalone-browser', scheme: location.protocol.replace(':', ''), developmentFreshStart: false, standaloneBrowser: true };
    if (pathname === '/api/auth/status') { const status = await vault().status(); return { configured: status.configured, authenticated: status.unlocked, provider: 'browser-passcode', googleAvailable: false, standaloneBrowser: true }; }
    if (pathname === '/api/auth/setup' && method === 'POST') {
      const password = String(bodyOf(options).password || '');
      await vault().setup(password, initialState());
      return { ok: true, auth: { configured: true, authenticated: true, provider: 'browser-passcode' }, recoveryNotice: 'There is no recovery backdoor. Keep this passcode safe.' };
    }
    if (pathname === '/api/auth/login' && method === 'POST') { await vault().unlock(String(bodyOf(options).password || '')); return { ok: true, auth: { configured: true, authenticated: true, provider: 'browser-passcode' } }; }
    if (pathname === '/api/auth/logout' && method === 'POST') { vault().lock(); return { ok: true }; }

    let state = requireUnlocked();
    if (window.HexiGridAndroidProviderKeys && state.providers?.some(provider => provider.secret)) {
      providerMigration ||= save(state).finally(() => { providerMigration = null; });
      await providerMigration;
      state = requireUnlocked();
    }
    if (window.HexiGridAndroidOwnerMemory) {
      const result = await window.HexiGridAndroidOwnerMemory.request({ url, method, options, state,
        save: () => save(state), addActivity: (kind, detail) => addActivity(state, kind, detail),
        addReceipt: values => addReceipt(state, values) });
      if (result !== null) return result;
    }
    const evaluationResult = await handleEvaluations(pathname, method, options, state);
    if (evaluationResult !== null) return evaluationResult;
    if (pathname.startsWith('/api/workspace/') && window.HexiGridAndroidWorkspace) {
      const result = await window.HexiGridAndroidWorkspace.request(url, options);
      if (result !== null) return result;
    }
    if (pathname === '/api/agent-interface') return {
      product: 'HexiGrid', schemaVersion: '1.0', appVersion: '0.0.1', interface: 'agent-workspace',
      presentation: { human: '/', agent: '/agent-interface.html', machine: '/api/agent-interface' },
      security: { authenticationRequired: true, csrfRequiredForBrowserMutations: false, secretsAcceptedInChat: false, permissionBypassAvailable: false, rule: 'The agent interface has no access that the human interface does not have.' },
      operatingRules: ['Read the current snapshot before acting.', 'Never request, display, log, or place secrets in a prompt.', 'Tell the human to enter credentials only in the visible AI connections screen.', 'Do not claim success without a successful response and receipt.', 'Do not change policy to bypass a denial.', 'Stop for sign-in, consent, payment, identity selection, permissions, or approval.'],
      resources: { snapshot: { method: 'GET', path: '/api/bootstrap' }, agents: { method: 'GET', path: '/api/agents' }, models: { method: 'GET', path: '/api/models' }, usageBudget: { method: 'GET', path: '/api/usage/budget', response: '{budget,enforcement}' } },
      actions: { updateSettings: { method: 'PATCH', path: '/api/settings' }, createAgent: { method: 'POST', path: '/api/agents', required: ['name'] }, updateAgent: { method: 'PATCH', path: '/api/agents/{agentId}' }, createRoom: { method: 'POST', path: '/api/rooms', required: ['name'] }, updateRoom: { method: 'PATCH', path: '/api/rooms/{roomId}' }, sendRoomMessage: { method: 'POST', path: '/api/rooms/{roomId}/messages', required: ['content'] }, testProvider: { method: 'POST', path: '/api/providers/{providerId}/test' }, updateProviderLimits: { method: 'PATCH', path: '/api/providers/{providerId}/limits', ownerOnly: true, contentType: 'application/json', required: [], optional: ['maxInputTokens', 'maxOutputTokens'], bodySchema: { type: 'object', minProperties: 1, additionalProperties: false, properties: { maxInputTokens: { type: ['integer', 'null'], minimum: 1, maximum: 1000000 }, maxOutputTokens: { type: ['integer', 'null'], minimum: 1, maximum: 32768 } } }, response: '{provider,receipt}', note: 'Unlocked browser-vault owner only. Partial updates preserve omitted fields; null clears a field. Empty bodies, unknown fields and unsupported on-device providers are rejected. Does not change credentials, URL, models, enabled state or policy/grants.' } },
      platform: { standaloneBrowser: true, unavailableActionsMustReturn: { status: 409, field: 'platformUnavailable' } }
    };
    if (pathname === '/api/bootstrap') {
      const snapshot = publicState(state);
      snapshot.agentLinks = [];
      try {
        const phoneLink = await androidAgentLink();
        if (phoneLink) snapshot.agentLinks = await phoneLink.connections();
      } catch {
        // Companion is optional: a Link vault/transport error must not take the local workspace offline.
        // The Android Link panel reads and reports its own status independently.
      }
      return snapshot;
    }
    if (pathname === '/api/usage/budget' && method === 'GET') return { budget: providerApi().usageBudgetFeedback(state.settings.tokenBudget7d, state.usage), enforcement: 'reserved-direct-browser-and-webllm; unmetered-phone-or-media-routes-fail-closed' };
    if (pathname === '/api/usage/reserve' && method === 'POST') {
      const body = bodyOf(options);
      return reserveBrowserUsage(body);
    }
    if (pathname === '/api/usage/budget' && method === 'PUT') {
      const body = bodyOf(options);
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['tokens', 'expectedTokens', 'approved'].includes(key)) ||
          !(body.tokens === null || (Number.isSafeInteger(body.tokens) && body.tokens > 0 && body.tokens <= 1000000000))) failure(400, 'Set a positive 7-day token budget or null to disable it.');
      if (!Object.hasOwn(body, 'expectedTokens')) failure(400, 'Read the current budget first and supply expectedTokens.');
      if (state.settings.workMode === 'plan') failure(403, 'Planning mode cannot change the usage budget.');
      if (state.settings.approvalPolicy !== 'full' && body.approved !== true) failure(409, 'Approve this local budget change.', { approvalRequired: true });
      if (budgetWritePending) failure(409, 'A budget update is in progress; refresh before saving.');
      if (body.expectedTokens !== (state.settings.tokenBudget7d ?? null)) failure(409, 'The budget changed; refresh before saving.');
      budgetWritePending = true;
      try {
        state.settings.tokenBudget7d = body.tokens;
        const receipt = addReceipt(state, { action: 'usage:budget-change', capability: 'write_workspace', risk: 'high', detail: 'Changed the local 7-day token budget. Provider accounts and credits were unchanged.' });
        await save(state);
        return { tokenBudget7d: body.tokens, receiptId: receipt.id };
      } finally { budgetWritePending = false; }
    }
    if (pathname === '/api/network') return { enabled: false, urls: [], pairingCode: '', standaloneBrowser: true };
    if (pathname === '/api/agent-links' || /^\/api\/agent-links\//.test(pathname) || /^\/api\/rooms\/[^/]+\/(?:turns|stop)$/.test(pathname)) {
      const phoneLink = await androidAgentLink();
      if (phoneLink) {
        const result = await phoneLink.request(pathname, method, options, state, () => save(state));
        if (result !== null) return result;
      }
    }
    if (pathname === '/api/agents' && method === 'GET') return { agents: structuredClone(state.agents) };
    if (pathname === '/api/search' && method === 'GET') {
      const query = String(url.searchParams.get('q') || '').trim().slice(0, 120);
      if (query.length < 2) failure(400, 'Enter at least 2 characters to search.');
      const needle = query.toLocaleLowerCase();
      const matches = (...values) => values.some(value => String(value ?? '').toLocaleLowerCase().includes(needle));
      const excerpt = value => { const text = String(value || '').replace(/\s+/g, ' ').trim(); const at = text.toLocaleLowerCase().indexOf(needle); const start = at < 0 ? 0 : Math.max(0, at - 42); const end = Math.min(text.length, start + 150); return `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`; };
      const results = [];
      for (const room of state.rooms || []) {
        if (room.archived) continue;
        const names = (room.agentIds || []).map(agentId => state.agents.find(item => item.id === agentId)?.name || '');
        if (matches(room.name, room.description, ...names)) results.push({ kind: 'chat', id: room.id, title: room.name, subtitle: `${names.length} agent${names.length === 1 ? '' : 's'} · conversation`, excerpt: room.description || names.join(', ') });
        for (const message of room.messages || []) if (matches(message.content)) results.push({ kind: 'chat', id: room.id, messageId: message.id || '', title: room.name, subtitle: `${message.role === 'user' ? 'You' : message.author || state.agents.find(item => item.id === message.agentId)?.name || 'Room'} · ${message.createdAt || ''}`, excerpt: excerpt(message.content) });
      }
      for (const agent of state.agents || []) if (matches(agent.name, agent.externalEmail, agent.accountLabel, agent.personality, agent.role, agent.specialties, agent.model)) results.push({ kind: 'agent', id: agent.id, title: agent.name, subtitle: agent.role || agent.model || 'Agent profile', excerpt: excerpt([agent.personality, agent.specialties, agent.model].filter(Boolean).join(' · ')) });
      const runsByTask = new Map();
      for (const run of state.taskRuns || []) { if (!runsByTask.has(run.taskId)) runsByTask.set(run.taskId, []); runsByTask.get(run.taskId).push(run); }
      for (const task of state.tasks || []) {
        const runs = runsByTask.get(task.id) || [];
        if (!matches(task.name, task.prompt, task.lastOutput, task.lastError, ...runs.map(run => run.output))) continue;
        results.push({ kind: 'task', id: task.id, title: task.name, subtitle: `${String(task.status || 'paused').replace('_', ' ')} · ${state.agents.find(item => item.id === task.agentId)?.name || 'Unassigned agent'}`, excerpt: excerpt(task.lastOutput || task.prompt || task.lastError) });
      }
      for (const memory of state.memories || []) {
        if (!matches(memory.content, memory.category, memory.valid_while, memory.source)) continue;
        const owner = state.agents.find(item => item.id === memory.agentId);
        if (owner) results.push({ kind: 'memory-note', id: memory.id, agentId: owner.id, store: 'notes', title: memory.category || 'Agent note', subtitle: `${owner.name} · ${memory.status || 'active'} note`, excerpt: excerpt(memory.content) });
      }
      for (const owner of state.agents || []) {
        const skills = (state.agentSkills || []).filter(skill => skill.agentId === owner.id).slice(0, 20);
        for (const skill of skills) {
          if (!matches(JSON.stringify(skill))) continue;
          results.push({ kind: 'memory-skill', id: skill.id, agentId: owner.id, store: 'skills', title: skill.title || skill.name || 'Learned skill', subtitle: `${owner.name} · saved skill`, excerpt: excerpt(skill.description || skill.content || skill.instructions || skill.title || skill.name) });
        }
      }
      const score = item => { const title = String(item.title || '').toLocaleLowerCase(); return (title === needle ? 100 : title.startsWith(needle) ? 60 : title.includes(needle) ? 40 : 0) + (item.kind === 'chat' ? 4 : 0); };
      results.sort((left, right) => score(right) - score(left));
      const sourceCount = { chat: 0, agent: 0, task: 0, memory: 0 };
      const balanced = results.filter(item => { const source = item.kind === 'chat' ? 'chat' : item.kind === 'agent' ? 'agent' : item.kind === 'task' ? 'task' : 'memory'; if (sourceCount[source] >= (source === 'memory' ? 10 : 8)) return false; sourceCount[source] += 1; return true; });
      return { query, results: balanced.slice(0, 30) };
    }
    if (pathname === '/api/rooms' && method === 'GET') return { rooms: structuredClone(state.rooms) };
    if (pathname === '/api/models' && method === 'GET') {
      const models = state.providers.flatMap((provider) => (provider.modelMeta || provider.modelIds.map((modelId) => ({ id: modelId, label: modelId }))).map((model) => ({
        id: `provider:${provider.id}:${model.id}`,
        label: model.label || model.id,
        provider: provider.name,
        providerId: provider.id,
        local: Boolean(provider.local),
        browser: provider.kind === 'browser-webllm',
        androidApp: model.kind === 'android-app',
        packageName: model.packageName || '',
        modelMeta: model,
        pricing: model.pricing || null
      })));
      return { models, selected: state.settings.model, policy: state.settings.modelPolicy };
    }

    const providerResult = await handleProviders(pathname, method, options, state);
    if (providerResult) return providerResult;

    if (pathname === '/api/on-device/providers' && method === 'POST') {
      const body = bodyOf(options); const models = Array.isArray(body.models) ? body.models : [];
      if (!models.length) failure(400, 'Choose an on-device model.');
      const safeModels = models.slice(0, 100).map((item) => {
        if (item?.kind !== 'android-app') return item;
        if (item.id !== 'meta-ai-app' || item.packageName !== 'com.facebook.aura') failure(400, 'This phone app connection is not supported.');
        return { id: 'meta-ai-app', label: clean(item.label, 'Meta AI app').slice(0, 240), kind: 'android-app', packageName: 'com.facebook.aura' };
      });
      const usesPhoneApp = safeModels.some((item) => item?.kind === 'android-app');
      const provider = { id: id('provider'), name: clean(body.name, 'This device'), kind: 'browser-webllm', deviceId: clean(body.deviceId), baseUrl: 'browser://webllm', apiStyle: 'browser-webllm', local: !usesPhoneApp, browser: true, enabled: true, capabilities: ['chat'], modelIds: safeModels.map((item) => item.id), modelMeta: safeModels, createdAt: now(), lastError: '' };
      state.providers.push(provider); if (!state.settings.model) state.settings.model = `provider:${provider.id}:${provider.modelIds[0]}`;
      addReceipt(state, { action: `provider:${provider.id}:connect`, capability: 'conversation', detail: usesPhoneApp ? `${provider.name} was added as a phone app; a room reply has not been verified yet.` : `${provider.name} was added without an API key.`, source: usesPhoneApp ? 'android-app-bridge' : 'browser-webllm' }); await save(state);
      return { provider: publicProvider(provider) };
    }

    if (pathname === '/api/settings' && method === 'PATCH') {
      const patch = bodyOf(options);
      if (Object.hasOwn(patch, 'hiddenCallContacts')) {
        if (!Array.isArray(patch.hiddenCallContacts) || patch.hiddenCallContacts.some(id => typeof id !== 'string' || !(state.agentLinks || []).some(link => link.id === id))) throw new Error('Phonebook contacts must identify existing paired Links.');
        patch.hiddenCallContacts = [...new Set(patch.hiddenCallContacts)];
      }
      const goalChanged = Object.hasOwn(patch, 'activeGoal');
      const activeGoal = goalChanged ? setStandaloneWorkspaceGoal(state.settings, patch.activeGoal) : state.settings.activeGoal;
      state.settings = { ...state.settings, ...patch, owner: { ...state.settings.owner, ...(patch.owner || {}) }, activeGoal,
        goalHistory: Array.isArray(state.settings.goalHistory) ? state.settings.goalHistory : [],
        subagents: { ...state.settings.subagents, ...(patch.subagents || {}) }, communicationGuide: patch.communicationGuide ? { ...state.settings.communicationGuide, ...patch.communicationGuide } : state.settings.communicationGuide };
      await save(state); return { settings: publicState(state).settings };
    }
    if (pathname === '/api/models/refresh' && method === 'POST') {
      const errors = [];
      for (const provider of state.providers.filter((item) => item.kind === 'browser-cloud')) try { const found = await providerApi().discover(provider, await providerSecret(provider)); provider.modelIds = found.models.map((item) => item.id); provider.modelMeta = found.models; provider.lastError = ''; } catch (error) { provider.lastError = error.message; errors.push(`${provider.name}: ${error.message}`); }
      await save(state);
      const models = state.providers.flatMap((provider) => provider.modelIds.map((modelId) => ({ id: `provider:${provider.id}:${modelId}`, label: provider.modelMeta?.find((item) => item.id === modelId)?.label || modelId, provider: provider.name, providerId: provider.id, local: Boolean(provider.local) })));
      return { models, selected: state.settings.model, policy: state.settings.modelPolicy, error: errors.join(' ') };
    }
    if (pathname === '/api/usage/browser' && method === 'POST') {
      const body = bodyOf(options);
      if (body.failed === true) { abandonBrowserUsage(body.reservationId); return { ok: true, metering: 'unconfirmed-estimate-retained' }; }
      if (state.settings.tokenBudget7d != null && !body.reservationId) failure(409, 'Reserve the 7-day token allowance before on-device inference.', { code: 'USAGE_RESERVATION_REQUIRED' });
      if (body.reservationId) {
        return serializeUsageReservation(async () => {
          state = requireUnlocked();
          settleBrowserUsage(state, { reservationId: body.reservationId, model: body.model, agentId: null,
            inputTokens: body.inputTokens, outputTokens: body.outputTokens, inputText: body.inputText, outputText: body.outputText });
          await save(state);
          return { ok: true };
        });
      }
      state.usage.push({ id: id('usage'), agentId: null, model: body.model, inputTokens: Number(body.inputTokens) || providerApi().estimateTextTokens(body.inputText), outputTokens: Number(body.outputTokens) || providerApi().estimateTextTokens(body.outputText), estimated: !Number.isFinite(Number(body.inputTokens)), source: 'browser-webllm', createdAt: now() }); await save(state); return { ok: true };
    }

    if (pathname === '/api/agents' && method === 'POST') {
      const body = bodyOf(options); const name = clean(body.name, `Agent ${state.agents.length + 1}`);
      const voice = body.voiceProfile && typeof body.voiceProfile === 'object' ? body.voiceProfile : {};
      const agent = { id: id('agent'), name, accountLabel: clean(body.accountLabel, 'Standalone browser'), avatar: clean(body.avatar, name[0]?.toUpperCase() || 'A'), avatarImage: clean(body.avatarImage), color: clean(body.color, '#8d7dff'), status: 'local_ready', transport: 'browser', harness: '', ilandsAgentId: '', externalEmail: cleanEmail(body.externalEmail), runnerHome: '', workspacePath: '', personality: clean(body.personality), specialties: normalizeSpecialties(body.specialties ?? []), instructions: clean(body.instructions), rules: clean(body.rules), model: clean(body.model, state.settings.model), useGlobalCommunication: body.useGlobalCommunication !== false, voiceProfile: { engine: voice.engine === 'provider' ? 'provider' : 'browser', voiceName: clean(voice.voiceName).slice(0, 200), providerId: clean(voice.providerId).slice(0, 120), model: clean(voice.model).slice(0, 240), voiceId: clean(voice.voiceId).slice(0, 200), rate: Math.min(2, Math.max(.5, Number(voice.rate) || 1)), pitch: Math.min(2, Math.max(0, Number(voice.pitch) || 1)), volume: Math.min(1, Math.max(0, Number(voice.volume) || 1)) }, tags: Array.isArray(body.tags) ? body.tags.slice(0, 12) : [], createdAt: now(), updatedAt: now() };
      agent.appearanceDescription = typeof body.appearanceDescription === 'string' ? clean(body.appearanceDescription).slice(0, 600) : '';
      state.agents.push(agent); addActivity(state, 'agent', `${agent.name} was added to this browser.`); await save(state); return { agent };
    }
    const duplicate = pathname.match(/^\/api\/agents\/([^/]+)\/duplicate$/);
    if (duplicate && method === 'POST') { const source = state.agents.find((item) => item.id === duplicate[1]); if (!source) failure(404, 'Agent not found.'); const agent = { ...source, id: id('agent'), continuityLineage: null, name: `${source.name} copy`, externalEmail: '', createdAt: now(), updatedAt: now() }; state.agents.push(agent); await save(state); return { agent }; }
    const agentMatch = pathname.match(/^\/api\/agents\/([^/]+)$/);
    if (agentMatch) {
      const agent = state.agents.find((item) => item.id === agentMatch[1]); if (!agent) failure(404, 'Agent not found.');
      if (method === 'PATCH') {
        const patch = bodyOf(options);
        if (patch.specialties !== undefined) patch.specialties = normalizeSpecialties(patch.specialties);
        if (patch.appearanceDescription !== undefined) patch.appearanceDescription = typeof patch.appearanceDescription === 'string' ? clean(patch.appearanceDescription).slice(0, 600) : '';
        if (patch.voiceProfile && typeof patch.voiceProfile === 'object') {
          const voice = patch.voiceProfile;
          patch.voiceProfile = { engine: voice.engine === 'provider' ? 'provider' : 'browser', voiceName: clean(voice.voiceName).slice(0, 200), providerId: clean(voice.providerId).slice(0, 120), model: clean(voice.model).slice(0, 240), voiceId: clean(voice.voiceId).slice(0, 200), rate: Math.min(2, Math.max(.5, Number(voice.rate) || 1)), pitch: Math.min(2, Math.max(0, Number(voice.pitch) || 1)), volume: Math.min(1, Math.max(0, Number(voice.volume) || 1)) };
        }
        if (patch.externalEmail !== undefined) patch.externalEmail = cleanEmail(patch.externalEmail);
        Object.assign(agent, patch, { updatedAt: now() }); await save(state); return { agent };
      }
      if (method === 'DELETE') {
        if (state.settings.workMode === 'plan') failure(403, 'Plan mode does not permit removing agents.');
        if (state.memories.some(item => item.agentId === agent.id)) failure(409, 'This agent has saved memories. Export or remove them before removing its local profile.');
        if ((state.agentSkills || []).some(item => item.agentId === agent.id)) failure(409, 'This agent has saved skills. Retire or export them before removing its local profile.');
        state.agents = state.agents.filter(item => item.id !== agent.id);
        state.rooms.forEach(room => { room.agentIds = room.agentIds.filter(item => item !== agent.id); });
        addReceipt(state, { agentId: agent.id, action: 'agent:remove', capability: 'write_workspace', risk: 'high', detail: `Removed ${agent.name} from the agent list and rooms.` });
        await save(state); return { ok: true, connections: [] };
      }
    }

    if (pathname === '/api/rooms' && method === 'POST') {
      const body = bodyOf(options);
      const agentIds = body.agentIds === undefined ? [] : body.agentIds;
      if (!Array.isArray(agentIds) || agentIds.some(agentId => !state.agents.some(agent => agent.id === agentId))) failure(400, 'A selected agent is no longer available.');
      const room = { id: id('room'), name: clean(body.name, 'New room'), description: clean(body.description), agentIds: [...new Set(agentIds)], messages: [], createdAt: now() };
      state.rooms.push(room);
      await save(state);
      return { room };
    }
    const roomMatch = pathname.match(/^\/api\/rooms\/([^/]+)$/);
    if (roomMatch && method === 'PATCH') { const room = state.rooms.find((item) => item.id === roomMatch[1]); if (!room) failure(404, 'Room not found.'); const body = bodyOf(options); if (body.archived !== undefined && typeof body.archived !== 'boolean') failure(400, 'Archived must be true or false.'); if (body.archived !== undefined) room.archived = body.archived; if (body.name !== undefined) room.name = clean(body.name, room.name); if (body.description !== undefined) room.description = clean(body.description); if (Array.isArray(body.agentIds)) room.agentIds = body.agentIds.filter((agentId) => state.agents.some((agent) => agent.id === agentId)); await save(state); return { room }; }
    const organizeMessages = pathname.match(/^\/api\/rooms\/([^/]+)\/messages\/organize$/);
    if (organizeMessages && method === 'POST') {
      const source = state.rooms.find(item => item.id === organizeMessages[1]);
      if (!source) failure(404, 'Source room not found.');
      const body = bodyOf(options);
      const ids = body.messageIds;
      if (!['fork', 'move'].includes(body.mode) || !Array.isArray(ids) || ids.length < 1 || ids.length > 100 || ids.some(value => typeof value !== 'string') || new Set(ids).size !== ids.length) failure(400, 'Choose fork or move and select between 1 and 100 unique messages.');
      const active = room => ['ready', 'waiting', 'running'].includes(room.replyChain?.status);
      if (source.archived || active(source)) failure(409, source.archived ? 'Restore this room before organizing messages.' : 'Wait for this room’s active reply to finish before organizing messages.');
      const selected = source.messages.filter(message => ids.includes(message.id));
      if (selected.length !== ids.length) failure(409, 'Some selected messages changed. Refresh the room and select them again.');
      if (selected.some(message => !['user', 'agent'].includes(message.role) || message.linkedTurn?.status === 'queued')) failure(400, 'Only saved user and agent messages can be organized. Pending requests and system updates stay in their original room.');
      const cloneMessage = message => ({ id: id('msg'), role: message.role, ...(message.agentId ? { agentId: message.agentId } : {}), ...(message.author ? { author: message.author } : {}), content: message.content, ...(message.transport ? { transport: message.transport } : {}), ...(message.delivery ? { delivery: message.delivery } : {}), createdAt: message.createdAt });
      let destination;
      let createdRoom = null;
      if (body.mode === 'fork') {
        const name = clean(body.name, '').trim();
        if (!name) failure(400, 'Name the new conversation.');
        createdRoom = { id: id('room'), name, description: '', agentIds: [...source.agentIds], messages: selected.map(cloneMessage), createdAt: now() };
        state.rooms.push(createdRoom);
        destination = createdRoom;
      } else {
        destination = state.rooms.find(item => item.id === body.destinationRoomId);
        if (!destination || destination.id === source.id) failure(400, 'Choose a different destination room.');
        if (destination.archived || active(destination)) failure(409, destination.archived ? 'Restore the destination room first.' : 'Wait for the destination room’s active reply to finish.');
        destination.messages.push(...selected.map(cloneMessage));
        const selectedIds = new Set(ids);
        source.messages = source.messages.filter(message => !selectedIds.has(message.id));
      }
      await save(state);
      window.dispatchEvent(new CustomEvent('hexigrid:room-updated', { detail: { roomId: source.id } }));
      window.dispatchEvent(new CustomEvent('hexigrid:room-updated', { detail: { roomId: destination.id } }));
      return { sourceRoom: source, destinationRoom: destination, createdRoom, organizedCount: selected.length };
    }
    const userMessage = pathname.match(/^\/api\/rooms\/([^/]+)\/messages\/user$/);
    if (userMessage && method === 'POST') {
      const room = state.rooms.find(item => item.id === userMessage[1]);
      if (!room) failure(404, 'Room not found.');
      if (room.archived) failure(409, 'Restore this room before sending.');
      const body = bodyOf(options);
      const content = clean(body.content);
      if (!content) failure(400, 'Message is empty.');
      const selected = (Array.isArray(body.agentIds) ? body.agentIds : room.agentIds)
        .filter(agentId => state.agents.some(agent => agent.id === agentId));
      if (!selected.length) failure(400, 'Select at least one agent first.');
      room.agentIds = [...new Set([...room.agentIds, ...selected])];
      const message = { id: id('msg'), role: 'user', author: 'You', content, createdAt: now() };
      room.messages.push(message);
      await save(state);
      return { room, ownerMessageId: message.id };
    }
    const browserMessage = pathname.match(/^\/api\/rooms\/([^/]+)\/messages\/browser$/);
    if (browserMessage && method === 'POST') {
      const body = bodyOf(options);
      return serializeUsageReservation(async () => {
        const current = requireUnlocked();
        const room = current.rooms.find(item => item.id === browserMessage[1]);
        const agent = current.agents.find(item => item.id === body.agentId);
        if (!room || !agent) failure(404, 'Room or agent not found.');
        if (room.archived) failure(409, 'Restore this room before sending.');
        if (!room.agentIds.includes(agent.id)) failure(403, 'That agent is not a participant in this room.');
        const route = routeForModel(current, agent.model);
        if (route?.provider.kind !== 'browser-webllm') failure(400, 'Choose an agent assigned to an on-device browser model.');
        const modelMeta = (route.provider.modelMeta || []).find(item => item.id === route.model);
        const phoneApp = modelMeta?.kind === 'android-app' && modelMeta.id === 'meta-ai-app' && modelMeta.packageName === 'com.facebook.aura';
        const source = phoneApp ? 'android-app-bridge' : 'browser-webllm';
        const content = clean(body.content).slice(0, 20000);
        const replyError = clean(body.error).slice(0, 800);
        const usageReservationId = clean(body.usageReservationId).slice(0, 128);
        if (!content && !replyError) failure(400, 'The browser returned no reply.');
        const replyId = body.replyId;
        if (replyId !== undefined && (typeof replyId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(replyId))) failure(400, 'Invalid local reply ID.');
        const trace = { roomId: room.id, turnRequestId: body.turnRequestId, parentMessageId: body.parentMessageId };
        const traceFields = safeTraceFields(trace);
        const latestUserMessage = [...room.messages].reverse().find(item => item.role === 'user');
        const requestedParentId = traceFields.parentMessageId;
        if (requestedParentId && !room.messages.some(item => item.role === 'user' && item.id === requestedParentId)) failure(400, 'The trace parent must be a user message in this room.');
        const parentMessageId = requestedParentId || latestUserMessage?.id || null;
        const elapsedMs = Number.isSafeInteger(body.elapsedMs) && body.elapsedMs >= 0 && body.elapsedMs <= 86_400_000 ? body.elapsedMs : null;
        trace.parentMessageId = parentMessageId;
        trace.elapsedMs = elapsedMs;
        const silent = !replyError && room.agentIds.length > 1 && content === '[NO_REPLY]';
        const noReplyReceipts = Array.isArray(current.browserNoReplyReceipts)
          ? current.browserNoReplyReceipts : (current.browserNoReplyReceipts = []);
        const priorNoReply = replyId && noReplyReceipts.find(item => item.roomId === room.id && item.replyId === replyId);
        if (priorNoReply) {
          if (priorNoReply.agentId !== agent.id || !silent) failure(409, 'That reply ID belongs to a different local reply.');
          return { room, alreadySaved: true, silent: true };
        }
        const role = replyError ? 'system' : 'agent';
        const text = replyError ? `${phoneApp ? 'Phone app' : 'On-device model'} unavailable: ${replyError}` : content;
        const existing = replyId && room.messages.find(item => item.browserReplyId === replyId);
        if (existing) {
          if (existing.agentId !== agent.id || existing.role !== role || existing.content !== text) failure(409, 'That reply ID belongs to a different local reply.');
          return { room, message: existing, alreadySaved: true };
        }
        let usageReservationSettled = false;
        let usageRow = null;
        if (replyError) {
          if (usageReservationId) abandonBrowserUsage(usageReservationId);
        } else if (usageReservationId) {
          usageRow = settleBrowserUsage(current, { reservationId: usageReservationId, model: agent.model, agentId: agent.id,
            inputTokens: body.inputTokens, outputTokens: body.outputTokens, inputText: body.inputText, outputText: body.outputText || content, elapsedMs });
          usageReservationSettled = true;
        } else if (current.settings.tokenBudget7d != null) {
          failure(409, 'Reserve the 7-day token allowance before on-device inference.', { code: 'USAGE_RESERVATION_REQUIRED' });
        }
        const message = silent ? null : { id: id('msg'), role, agentId: agent.id, author: agent.name, content: text, transport: phoneApp ? 'android-app-bridge' : 'browser-webllm', delivery: phoneApp && !replyError ? 'phone-app' : 'local-only', createdAt: now(), ...safeTraceFields({ ...trace, elapsedMs: undefined }), ...(replyId ? { browserReplyId: replyId } : {}) };
        if (message) room.messages.push(message);
        else if (replyId) noReplyReceipts.push({ roomId: room.id, replyId, agentId: agent.id, createdAt: now() });
        if (!replyError && !usageReservationSettled) {
          const inputCount = Number.isSafeInteger(body.inputTokens) && body.inputTokens >= 0 ? body.inputTokens : null;
          const outputCount = Number.isSafeInteger(body.outputTokens) && body.outputTokens >= 0 ? body.outputTokens : null;
          usageRow = { id: id('usage'), agentId: agent.id, model: agent.model,
            inputTokens: inputCount ?? providerApi().estimateTextTokens(body.inputText || ''),
            outputTokens: outputCount ?? providerApi().estimateTextTokens(body.outputText || content),
            estimated: inputCount === null || outputCount === null, source, createdAt: now(), ...safeTraceFields({ ...trace, elapsedMs }) };
        }
        if (usageRow && !usageReservationSettled) { current.usage.push(usageRow); current.usage = current.usage.slice(-10000); }
        if (message && usageRow?.id) message.usageId = usageRow.id;
        const receipt = addReceipt(current, { agentId: agent.id, action: `${phoneApp ? 'phone-app' : 'browser-model'}:${route.model}`, capability: 'conversation', risk: replyError ? 'medium' : 'low', status: replyError ? 'failed' : 'completed', detail: replyError || `${agent.name} ${silent ? 'chose not to reply' : 'replied'} through ${phoneApp ? 'the connected Meta AI phone app' : 'the browser model'}.`, source, roomId: room.id, turnRequestId: traceFields.turnRequestId, parentMessageId, elapsedMs });
        addActivity(current, 'chat', replyError ? `${agent.name} could not answer through the selected ${phoneApp ? 'phone app' : 'on-device model'}.` : silent ? `${agent.name} chose not to reply in this group.` : `${agent.name} answered through the selected ${phoneApp ? 'phone app' : 'on-device model'}.`);
        await save(current);
        return { room, ...(message ? { message } : {}), receipt, ...(silent ? { silent: true } : {}) };
      });
    }
    const messages = pathname.match(/^\/api\/rooms\/([^/]+)\/messages$/);
    if (messages && method === 'POST') {
      const room = state.rooms.find((item) => item.id === messages[1]); if (!room) failure(404, 'Room not found.'); if (room.archived) failure(409, 'Restore this room before sending.'); const body = bodyOf(options);
      if (roomTurns.has(room.id)) failure(409, 'This room is already replying. Stop it or wait.');
      if (body.includeUserMessage === false && body.parentMessageId != null &&
          body.parentMessageId !== room.messages.findLast(item => item.role === 'user')?.id) {
        failure(409, 'The chat changed before this reply started.');
      }
      const selected = (Array.isArray(body.agentIds) ? body.agentIds : room.agentIds).map((agentId) => state.agents.find((agent) => agent.id === agentId)).filter(Boolean); if (!selected.length) failure(400, 'Select at least one agent first.');
      const turn = { requestId: clean(body.requestId, id('turn')), controller: new AbortController() };
      roomTurns.set(room.id, turn);
      const signal = options.signal ? AbortSignal.any([options.signal, turn.controller.signal]) : turn.controller.signal;
      try {
        if (body.includeUserMessage !== false) { const content = clean(body.content); if (!content) failure(400, 'Message is empty.'); room.messages.push({ id: id('msg'), role: 'user', author: 'You', content, createdAt: now() }); await save(state); }
        const latestUserMessage = [...room.messages].reverse().find(item => item.role === 'user');
        const trace = { roomId: room.id, turnRequestId: turn.requestId, parentMessageId: latestUserMessage?.id || null };
        for (const selectedAgent of selected) {
          signal.throwIfAborted();
          state = requireUnlocked();
          checkUsageBudget(state);
          const currentRoom = state.rooms.find(item => item.id === room.id);
          const currentAgent = state.agents.find(item => item.id === selectedAgent.id);
          if (!currentRoom || !currentAgent || !currentRoom.agentIds.includes(currentAgent.id)) continue;
          const responderStartedAt = Date.now();
          try {
            const result = await completeAgent(state, currentAgent, currentRoom, clean(body.imageDataUrl), signal, trace);
            signal.throwIfAborted();
            state = requireUnlocked();
            const latestRoom = state.rooms.find(item => item.id === room.id);
            if (!latestRoom || !latestRoom.agentIds.includes(currentAgent.id)) continue;
            const silent = latestRoom.agentIds.length > 1 && String(result.content || '').trim() === '[NO_REPLY]';
            let usageId = result.usageId || null;
            const usageSource = result.source || 'direct-browser';
            if (!result.usageRecorded) {
              const exactCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
              const usage = { id: id('usage'), agentId: currentAgent.id, model: currentAgent.model,
                inputTokens: exactCount(result.inputTokens) ?? providerApi().estimateTextTokens(result.inputText || ''),
                outputTokens: exactCount(result.outputTokens) ?? providerApi().estimateTextTokens(result.outputText ?? result.content),
                estimated: exactCount(result.inputTokens) === null || exactCount(result.outputTokens) === null,
                source: usageSource, createdAt: now(), ...safeTraceFields({ ...trace, elapsedMs: result.elapsedMs ?? Date.now() - responderStartedAt }) };
              state.usage.push(usage); state.usage = state.usage.slice(-10000); usageId = usage.id;
            }
            const phoneApp = usageSource === 'android-app-bridge';
            if (!silent) latestRoom.messages.push({ id: id('msg'), role: 'agent', agentId: currentAgent.id, author: currentAgent.name, content: result.content,
              transport: phoneApp ? 'android-app-bridge' : 'direct-browser', delivery: phoneApp ? 'phone-app' : 'direct-browser', source: usageSource,
              createdAt: now(), ...safeTraceFields(trace), ...(usageId ? { usageId } : {}) });
            addReceipt(state, { agentId: currentAgent.id, action: `${phoneApp ? 'phone-app' : 'model'}:${currentAgent.model}`, capability: 'conversation', source: usageSource,
              detail: `${currentAgent.name} ${silent ? 'chose not to reply' : 'replied'} through ${phoneApp ? 'the connected phone app' : 'a direct browser HTTPS request'}.`,
              ...safeTraceFields({ ...trace, elapsedMs: result.elapsedMs ?? Date.now() - responderStartedAt }) });
          } catch (error) {
            if (signal.aborted) throw error;
            state = requireUnlocked();
            const latestRoom = state.rooms.find(item => item.id === room.id);
            const detail = ['LOCAL_TOKEN_BUDGET_EXHAUSTED', 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED', 'PROVIDER_INPUT_CONTEXT_LIMIT'].includes(error?.code || error?.body?.code)
              ? String(error.message || '').slice(0, 500)
              : `${selectedAgent.name} could not reply. Check their model connection and try again.`;
            if (latestRoom && latestRoom.agentIds.includes(selectedAgent.id)) latestRoom.messages.push({ id: id('msg'), role: 'system', agentId: selectedAgent.id, author: selectedAgent.name, content: detail, delivery: 'failed', createdAt: now(), ...safeTraceFields({ ...trace, elapsedMs: Date.now() - responderStartedAt }) });
            addReceipt(state, { agentId: selectedAgent.id, action: `model:${selectedAgent.model}`, capability: 'conversation', risk: 'medium', status: 'failed', detail: `${selectedAgent.name} could not complete the room reply.`, source: 'direct-browser', ...safeTraceFields({ ...trace, elapsedMs: Date.now() - responderStartedAt }) });
          }
          await save(state);
          const savedRoom = state.rooms.find(item => item.id === room.id);
          if (savedRoom) Object.assign(room, savedRoom);
          if (typeof window.CustomEvent === 'function') window.dispatchEvent(new window.CustomEvent('hexigrid:room-updated', { detail: { roomId: room.id } }));
        }
        signal.throwIfAborted();
        return { room };
      } finally { if (roomTurns.get(room.id) === turn) roomTurns.delete(room.id); }
    }
    const stopRoom = pathname.match(/^\/api\/rooms\/([^/]+)\/stop$/);
    if (stopRoom && method === 'POST') {
      if (!state.rooms.some((room) => room.id === stopRoom[1])) failure(404, 'Room not found.');
      const body = bodyOf(options);
      if (typeof body.requestId !== 'string' || !body.requestId.trim()) failure(400, 'Specify the reply requestId to stop.');
      const turn = roomTurns.get(stopRoom[1]);
      if (turn && turn.requestId !== body.requestId) failure(409, 'This stop request belongs to a different reply.');
      turn?.controller.abort();
      addReceipt(state, { action: 'room:stop', capability: 'conversation', risk: 'low', status: turn ? 'cancelled' : 'completed', detail: turn ? 'The owner stopped a room reply; saved messages were retained.' : 'No active server reply remained for this stop request.' });
      await save(state);
      return { stopped: Boolean(turn), roomId: stopRoom[1] };
    }
    if (pathname === '/api/assistant' && method === 'POST') {
      checkUsageBudget(state);
      const content = clean(bodyOf(options).content);
      const model = state.settings.assistantModel ?? state.settings.model;
      const route = routeForModel(state, model);
      if (!route || route.provider.kind !== 'browser-cloud') failure(400, 'Choose a connected cloud model first.');
      const result = await completeProviderWithUsage({ model, messages: [
        { role: 'system', content: 'You are the HexiGrid control assistant. Explain setup in plain language. Never claim to use a tool unless a receipt confirms it.' },
        { role: 'user', content }
      ], source: 'direct-browser' });
      state = requireUnlocked();
      if (!result.usageRecorded) {
        state.usage.push({ id: id('usage'), model, inputTokens: Number(result.inputTokens) || 0, outputTokens: Number(result.outputTokens) || 0, source: 'direct-browser', createdAt: now() });
        await save(state);
      }
      return { content: result.content, model };
    }
    if (pathname === '/api/communication/preview' && method === 'POST') { const body = bodyOf(options); return { content: `Got it — ${clean(body.message, 'I’ll keep replies clear, natural, and brief.')}` }; }

    if (pathname === '/api/live/speech' && method === 'POST') {
      if (state.settings.tokenBudget7d != null) failure(422, 'Speech generation cannot be bounded by the configured 7-day token limit. Clear the local token limit to use it.', { code: 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED' });
      const body = bodyOf(options); const provider = state.providers.find((item) => item.id === clean(body.providerId));
      if (!provider || !provider.capabilities?.includes('speech')) failure(400, 'Choose a provider configured for speech generation.');
      if (!provider.modelIds.includes(clean(body.model))) failure(400, 'Choose one of this provider’s configured speech models.');
      const result = await providerApi().speech(provider, await providerSecret(provider), { model: body.model, voice: body.voice, text: body.text });
      addReceipt(state, { action: 'generate_speech', capability: 'generate_media', risk: 'medium', detail: `${provider.name} generated a voice clip directly for this browser.` }); await save(state);
      return { media: { type: 'audio', audioBlob: result.audioBlob, mimeType: result.mimeType, model: clean(body.model), voice: clean(body.voice) } };
    }

    if (pathname === '/api/live/transcripts' && method === 'GET') return { transcripts: structuredClone(state.liveTranscripts || []) };
    if (pathname === '/api/live/email-receipt' && method === 'POST') {
      const body = bodyOf(options); const agent = state.agents.find((item) => item.id === clean(body.agentId));
      const action = ['send', 'invite', 'check'].includes(body.action) ? body.action : ''; const receiptStatus = ['completed', 'failed'].includes(body.status) ? body.status : '';
      if (!agent || !action || !receiptStatus) failure(400, 'That agent email receipt is invalid.');
      const receipt = addReceipt(state, { agentId: agent.id, action: `agent_email:${action}`, capability: action === 'check' ? 'network_read' : 'external_write', risk: action === 'invite' ? 'medium' : 'low', status: receiptStatus, source: 'agent-email', detail: `${agent.name} email action ${receiptStatus}.` });
      await save(state); return { receipt };
    }
    if (pathname === '/api/live/transcripts' && method === 'POST') {
      const body = bodyOf(options);
      const entries = Array.isArray(body.entries) ? body.entries.slice(-600).map((entry) => ({ role: ['user', 'agent', 'system'].includes(entry?.role) ? entry.role : 'system', agentId: clean(entry?.agentId) || null, speaker: clean(entry?.speaker, entry?.role === 'user' ? 'You' : 'HexiGrid'), text: clean(entry?.text).slice(0, 12000), createdAt: clean(entry?.createdAt, now()) })).filter((entry) => entry.text) : [];
      if (!entries.length) failure(400, 'Save a live conversation before saving its transcript.');
      const transcript = { id: id('transcript'), title: clean(body.title, 'Live session').slice(0, 160), agentId: clean(body.agentId) || null, roomId: clean(body.roomId) || null, entries, createdAt: now(), updatedAt: now() };
      state.liveTranscripts = [transcript, ...(state.liveTranscripts || [])].slice(0, 100); addReceipt(state, { action: `live-transcript:${transcript.id}:save`, capability: 'write_local', detail: 'A live transcript was saved to this browser.' }); await save(state); return { transcript };
    }
    const liveTranscript = pathname.match(/^\/api\/live\/transcripts\/([a-z0-9-]+)$/);
    if (liveTranscript && method === 'DELETE') { const before = state.liveTranscripts?.length || 0; state.liveTranscripts = (state.liveTranscripts || []).filter((item) => item.id !== liveTranscript[1]); if (state.liveTranscripts.length === before) failure(404, 'Transcript not found.'); await save(state); return { ok: true }; }

    if (pathname === '/api/backup/export' && method === 'POST') { const passphrase = String(bodyOf(options).passphrase || ''); const backup = structuredClone(state); backup.providers = backup.providers.map(({ secret, credentialRef, ...provider }) => ({ ...provider, secret: '' })); const envelope = await window.HexiGridBrowserCrypto.encryptWithPassphrase({ format: 'hexigrid-standalone-backup', version: 1, state: backup }, passphrase); return { envelope, filename: `hexigrid-browser-backup-${new Date().toISOString().slice(0, 10)}.json` }; }
    if (pathname === '/api/backup/import' && method === 'POST') { const body = bodyOf(options); const decoded = await window.HexiGridBrowserCrypto.decryptWithPassphrase(body.envelope, String(body.passphrase || '')); if (decoded?.format !== 'hexigrid-standalone-backup' || !decoded.state?.settings || !Array.isArray(decoded.state.agents) || !Array.isArray(decoded.state.providers)) failure(400, 'This backup does not contain valid HexiGrid browser data.'); decoded.state.providers = decoded.state.providers.map(({ secret, credentialRef, ...provider }) => ({ ...provider, secret: '' })); await vault().replaceFromBackup(decoded.state); previousState = state; return { ok: true, state: publicState(decoded.state) }; }
    if (pathname === '/api/backup/rollback' && method === 'POST') { if (!previousState) failure(409, 'No browser restore is available to roll back.'); const restored = previousState; await vault().replaceFromBackup(restored); previousState = state; return { ok: true, state: publicState(restored) }; }

    const unsupported = pathname.startsWith('/api/workspace') ? 'The browser sandbox cannot open operating-system project folders. Use downloaded/uploaded files or a paired desktop host.'
      : pathname.startsWith('/api/tasks') ? 'Background autonomous tasks cannot be guaranteed after a mobile browser closes. Use a paired always-on host for scheduling.'
      : pathname.startsWith('/api/plugins') || pathname.startsWith('/api/mcp') ? 'Executable plugins and MCP containers require an isolated host. Direct cloud chat and on-device models remain available here.'
      : 'This action needs a HexiGrid host and is unavailable in standalone browser mode.';
    failure(409, unsupported, { platformUnavailable: true, standaloneBrowser: true });
  }

  function shouldFallback(response, body, contentType, path = '', method = 'GET') {
    if (active) return true;
    // Only positive discovery of a static deployment selects the browser
    // vault. A dropped connection or missing mutation route is not evidence
    // that this is a different workspace; never replay a write there.
    return method.toUpperCase() === 'GET' && ['/api/auth/status', '/api/bootstrap'].includes(path)
      && (response.status === 404 || response.status === 405) && !contentType.includes('application/json') && (!body || typeof body === 'string');
  }

  window.HexiGridStandalone = Object.freeze({ request, shouldFallback, isActive: () => active, activate: () => { active = true; } });
})();
