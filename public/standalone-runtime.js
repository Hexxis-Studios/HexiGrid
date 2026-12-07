(() => {
  const vault = () => window.HexiGridBrowserVault;
  const providerApi = () => window.HexiGridBrowserProviders;
  const providerRequiresKey = address => ['opencode.ai', 'api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com',
    'router.huggingface.co', 'api.deepseek.com', 'api.z.ai', 'api.x.ai'].includes(new URL(address).hostname.toLowerCase());
  const agentSkillSchema = () => window.HexiGridSkillSchema || import('/agent-skills.mjs');
  const agentSkillContext = () => window.HexiGridAgentSkillContext || import('/agent-skill-context.mjs');
  let active = Boolean(window.hexigridGuest);
  let authGeneration = 0;
  let closingWorkspace = false;
  const stateSessions = new WeakMap();
  let pinOperation = false;
  let googleWorkspaceOwner = null;
  let temporaryGoogleWorkspace = false;
  let temporaryPreferences = new Map();
  const closeTemporaryWorkspace = () => {
    if (!temporaryGoogleWorkspace) return;
    temporaryGoogleWorkspace = false;
    temporaryChatGPTCredentials.clear();
    temporaryGrokCredentials.clear();
    temporaryHuggingFaceCredentials.clear();
    temporaryPreferences.clear();
    temporaryPreferences = new Map();
    window.HexiGridPreferences?.clearTemporary?.();
    window.dispatchEvent?.(new Event('hexigrid:temporary-workspace-closed'));
  };
  const androidWorkspacePreference = 'hexigrid-android-workspace';
  const androidWorkspaceScope = () => temporaryGoogleWorkspace ? 'temporary' : window.HexiGridGoogle?.native
    ? window.HexiGridPreferences?.getItem(androidWorkspacePreference) || '' : '';
  const deviceProviderKeys = () => temporaryGoogleWorkspace ? null : window.HexiGridAndroidProviderKeys;
  const chatGPTPlugin = () => window.Capacitor?.Plugins?.HexiChatGptSignIn ||
    (window.Capacitor?.isPluginAvailable?.('HexiChatGptSignIn') ? window.Capacitor.registerPlugin('HexiChatGptSignIn') : null);
  const chatGPTModule = () => import('/chatgpt-plan.mjs');
  const chatGPTFetch = (...args) => window.HexiGridAndroidProviderHttp.fetch(...args);
  const temporaryChatGPTCredentials = new Map();
  const chatGPTUpdates = new Set();
  let chatGPTAttempt;
  let chatGPTSessionStores;
  const deviceAccountRuntimes = new Map();
  const temporaryGrokCredentials = new Map();
  const temporaryHuggingFaceCredentials = new Map();
  const grokModule = () => import('/grok-oauth.mjs');
  const huggingFaceModule = () => import('/huggingface-oauth.mjs');
  const deviceAccountKinds = new Map([
    ['grok-signin', { label: 'Grok', style: 'grok-oauth', baseUrl: 'https://api.x.ai/v1' }],
    ['huggingface-signin', { label: 'Hugging Face', style: 'huggingface-oauth', baseUrl: 'https://router.huggingface.co/v1' }]
  ]);
  const deviceAccountsByStyle = new Map([...deviceAccountKinds.values()].map(flow => [flow.style, flow]));
  const usesAccountSignIn = style => style === 'chatgpt-plan' || deviceAccountsByStyle.has(style);
  const roomTurns = new Map();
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
        brand: 'HexiGrid', model: '', modelPolicy: 'all-models', approvalPolicy: 'review',
        activeGoal: { id: null, title: '', status: 'idle', createdAt: null, updatedAt: null, completedAt: null }, goalHistory: [], subagents: { enabled: false, maxConcurrent: 1, inheritPolicy: true },
        communicationGuide: communicationDefaults(), owner: { displayName: 'Owner', avatarImage: '' },
        sync: { enabled: false, provider: 'google-drive', status: 'unavailable_in_standalone_browser', encrypted: true, configured: false, lastSyncAt: null },
        auth: { configured: true, provider: 'browser-passcode' }, plugins: { grants: {} }, autoStart: false, setupAcknowledged: false
      },
      agents: [], rooms: [], activity: [], usage: [], providers: [], receipts: [], memories: [], memoryFacts: [], memoryProposals: [], tasks: [], taskRuns: [],
      plugins: [], pluginPublishers: [], mcpServers: [], media: [], runnerProfiles: [], harnessConnections: [], liveTranscripts: [], deletedLiveTranscripts: [], agentSkills: [],
      evaluationCases: [], evaluationRuns: []
    };
  }

  function failure(status, message, extra = {}) {
    const error = new Error(message);
    error.status = status;
    error.body = { error: message, ...extra };
    throw error;
  }

  function invalidateWorkspaceSession() {
    const generation = authGeneration;
    authGeneration++;
    for (const runtime of deviceAccountRuntimes.values()) void runtime.then(({ signin }) => signin.cancel(generation), () => {});
    if (chatGPTAttempt) {
      chatGPTAttempt = undefined;
      void chatGPTPlugin()?.cancel().catch(() => {});
    }
    for (const turn of roomTurns.values()) turn.controller.abort();
    roomTurns.clear();
    browserUsageReservations.clear();
    return authGeneration;
  }

  function requireUnlocked() {
    if (closingWorkspace) failure(401, 'This workspace is closing.', { authRequired: true });
    if (googleWorkspaceOwner && window.HexiGridGoogle?.current()?.uid !== googleWorkspaceOwner) {
      invalidateWorkspaceSession();
      googleWorkspaceOwner = null;
      vault().lock();
      closeTemporaryWorkspace();
      failure(401, 'Continue with the Google account linked to this workspace.', { authRequired: true });
    }
    try {
      const state = vault().read();
      stateSessions.set(state, authGeneration);
      for (const provider of state.providers || []) {
        if (provider.apiStyle === 'chatgpt-plan' && provider.baseUrl === 'https://api.openai.com/v1' && provider.kind === undefined) {
          provider.kind = 'browser-cloud';
        }
      }
      for (const room of state.rooms || []) {
        const reply = room.replyChain;
        if (reply?.runner !== 'standalone-cloud' || !['ready', 'running'].includes(reply.status) || roomTurns.get(room.id)?.requestId === reply.requestId) continue;
        reply.interruptedAgentId = reply.currentAgentId || null;
        delete reply.currentAgentId;
        reply.status = 'interrupted';
        reply.error = reply.interruptedAgentId ? 'This device lost the reply before it could confirm the result. Continue with the remaining agents or retry this agent.' : 'This device lost the reply between responders. Continue to run the remaining agents.';
      }
      window.HexiGridChatWorkMode?.initializeChatWorkModes(state);
      return state;
    } catch (error) { failure(401, error.message, { authRequired: true }); }
  }

  function stopStandaloneReply(state, room, requestId, controlId) {
    const turn = roomTurns.get(room.id);
    const chain = room.replyChain;
    const savedTurn = chain?.runner === 'standalone-cloud' && chain.requestId === requestId &&
      ['ready', 'running', 'interrupted'].includes(chain.status);
    if (controlId && (!savedTurn || chain.controlId !== controlId || (turn && turn.requestId !== requestId))) return false;
    if (turn && turn.requestId !== requestId) failure(409, 'This stop request belongs to a different reply.');
    if (savedTurn) {
      chain.status = 'cancelled';
      chain.error = 'Reply stopped. Saved messages were retained.';
      delete chain.currentAgentId;
    }
    turn?.controller.abort('owner-stop');
    if (turn || savedTurn) addReceipt(state, { action: 'room:stop', capability: 'conversation', risk: 'low', status: 'cancelled',
      detail: 'The owner stopped a room reply; saved messages were retained.', roomId: room.id, turnRequestId: requestId });
    return Boolean(turn || savedTurn);
  }

  async function handleWorkspaceDocument(url, method, options, state) {
    const { workspaceDocument, workspaceDocumentDigest, workspaceDocumentKey, workspaceDocumentPath } = await import('/workspace-documents.mjs');
    const values = state.workspaceDocuments || [];
    if (url.pathname === '/api/workspace/tree' && method === 'GET') {
      const requested = url.searchParams.get('path') || '/';
      const folder = requested === '/' ? '' : requested.replace(/^\//, '');
      if (folder && !workspaceDocumentPath(folder, { directory: true })) failure(400, 'Choose a valid workspace folder.');
      const prefix = folder ? `${folder}/` : '';
      const entries = new Map();
      for (const record of values) {
        if (!record.path.startsWith(prefix)) continue;
        const [name, next] = record.path.slice(prefix.length).split('/');
        entries.set(name, { name, path: `/${prefix}${name}`, type: next ? 'directory' : 'file' });
      }
      if (!folder) {
        const phone = await window.HexiGridAndroidWorkspace?.request(url, options);
        for (const entry of phone?.entries || []) entries.set(entry.path, entry);
      }
      return { path: `/${folder}`, entries: [...entries.values()].sort((a, b) => a.name.localeCompare(b.name)) };
    }
    const body = method === 'PUT' ? bodyOf(options) : null;
    const input = body ? body.path : url.searchParams.get('path');
    const path = typeof input === 'string' ? input.replace(/^\//, '') : '';
    if (!workspaceDocumentPath(path)) failure(400, 'Choose a workspace text file, such as Notes.md.');
    const key = workspaceDocumentKey(path);
    const find = current => (current.workspaceDocuments || []).find(item => workspaceDocumentKey(item.path) === key);
    const previous = find(state);
    if (method === 'GET') {
      if (!previous) failure(404, 'This workspace document is unavailable.');
      return { path: `/${previous.path}`, content: previous.content, sha256: await workspaceDocumentDigest(previous.content) };
    }
    const document = workspaceDocument(path, body.content);
    if (!document) failure(400, 'Choose a UTF-8 text file up to 1 MB.');
    if (previous && (body.createOnly || previous.path !== path)) failure(409, 'A workspace document already has that name.', { code: 'workspace_file_exists' });
    if (!body.createOnly && (!previous || await workspaceDocumentDigest(previous.content) !== body.expectedSha256)) {
      failure(409, 'The workspace document changed. Reload it before saving.', { code: 'workspace_file_changed' });
    }
    const sha256 = await workspaceDocumentDigest(document.content);
    await vault().writeProjection(current => {
      if (find(current)?.content !== previous?.content || find(current)?.path !== previous?.path) {
        failure(409, 'The workspace document changed. Reload it before saving.', { code: 'workspace_file_changed' });
      }
      return { ...current, workspaceDocuments: [...(current.workspaceDocuments || []).filter(item => workspaceDocumentKey(item.path) !== key), document] };
    }, current => {
      if (current.settings.approvalPolicy === 'ask' && body.approved !== true) {
        failure(409, 'Approve saving this workspace file.', { approvalRequired: true });
      }
    });
    return { path: `/${document.path}`, sha256 };
  }

  function checkRoomProject(room, body) {
    if (Object.hasOwn(body, 'expectedMemoryProjectId') && body.expectedMemoryProjectId !== (room.memoryProjectId || null)) {
      failure(409, 'This chat’s Memory project changed. Review the current project before trying again.', { code: 'CHAT_MEMORY_PROJECT_CHANGED' });
    }
  }

  async function androidAgentLink() {
    if (!window.HexiGridAndroidProviderHttp || temporaryGoogleWorkspace) return null;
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

  async function hashText(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
  }

  function routeForModel(state, modelId) {
    const match = String(modelId || '').match(/^provider:([^:]+):(.+)$/);
    if (!match) return null;
    const provider = state.providers.find((item) => item.id === match[1]);
    const capabilities = Array.isArray(provider?.capabilities) ? provider.capabilities : ['chat'];
    return provider && capabilities.includes('chat') ? { provider, model: match[2] } : null;
  }

  const unavailableProviderModel = 'The assigned model is unavailable on this device. Reconnect its account in Connections or choose an available model in the agent profile.';
  const providerModelUnavailableCode = 'PROVIDER_MODEL_UNAVAILABLE';

  function assertAvailableAccountModel(state, route) {
    if (!route?.provider || !usesAccountSignIn(route.provider.apiStyle)) return;
    const { provider, model } = route;
    if (!provider.enabled || provider.invalid || provider.requiresLocalApproval || !provider.credentialRef ||
        !provider.modelIds?.includes(model) || (state.settings.modelPolicy === 'free-only' && !provider.local)) {
      failure(409, unavailableProviderModel, { code: providerModelUnavailableCode });
    }
  }

  async function checkedProviderEffort(state, model, effort = '') {
    if (effort === '') return '';
    const route = routeForModel(state, model);
    const { providerReasoningForModel } = await import('/provider-reasoning.mjs');
    if (typeof effort !== 'string' || !providerReasoningForModel(route?.provider, route?.model).supportedReasoningEfforts?.includes(effort)) {
      failure(400, 'Choose a thinking level supported by the selected provider model.');
    }
    return effort;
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
    const generation = stateSessions.get(state) ?? authGeneration;
    const checkSession = () => {
      if (generation !== authGeneration) failure(409, 'The workspace session closed before the change could be saved.');
    };
    checkSession();
    const deviceKeys = deviceProviderKeys();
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
      checkSession();
      await vault().write(state);
    } catch (error) {
      await Promise.allSettled(created.map(ref => deviceKeys.remove(ref)));
      throw error;
    }
    await Promise.allSettled(replaced.map(ref => deviceKeys.remove(ref)));
  }

  async function providerSecret(provider) {
    const flow = deviceAccountsByStyle.get(provider.apiStyle);
    if (flow) {
      if (!provider.credentialRef || provider.baseUrl !== flow.baseUrl) failure(409, `Connect this ${flow.label} account on this device.`);
      const runtime = await nativeDeviceAccountRuntime(flow.style);
      return runtime[temporaryGoogleWorkspace ? 'temporary' : 'protected'].access(provider.credentialRef);
    }
    if (provider.apiStyle === 'chatgpt-plan') {
      if (!provider.credentialRef) failure(409, 'Connect this ChatGPT account on this device.');
      return (await chatGPTCredentials()).access(provider.credentialRef);
    }
    const keys = deviceProviderKeys();
    if (provider.credentialRef && keys) return keys.get(provider.credentialRef);
    return provider.secret || '';
  }

  async function chatGPTCredentials() {
    chatGPTSessionStores ||= chatGPTModule().then(({ createChatGPTSessions }) => ({
      temporary: createChatGPTSessions({ read: id => temporaryChatGPTCredentials.get(id),
        write: (id, value) => temporaryChatGPTCredentials.set(id, value), remove: id => temporaryChatGPTCredentials.delete(id), fetcher: chatGPTFetch }),
      protected: createChatGPTSessions({ read: id => window.HexiGridAndroidProviderKeys.get(id),
        write: (id, value) => window.HexiGridAndroidProviderKeys.put(id, value), remove: id => window.HexiGridAndroidProviderKeys.remove(id), fetcher: chatGPTFetch })
    }));
    return (await chatGPTSessionStores)[temporaryGoogleWorkspace ? 'temporary' : 'protected'];
  }

  async function discoverBrowserProvider(provider, options) {
    if (provider.apiStyle === 'chatgpt-plan') {
      if (!provider.credentialRef) failure(409, 'Connect this ChatGPT account on this device.');
      const catalog = await (await chatGPTCredentials()).catalog(provider.credentialRef, options);
      return { ...catalog, message: 'ChatGPT account and model list checked.' };
    }
    const secret = await providerSecret(provider);
    if (provider.apiStyle === 'grok-oauth') return { models: await (await grokModule()).grokModels(secret, chatGPTFetch), message: 'Grok model list updated.' };
    if (provider.apiStyle === 'huggingface-oauth') return { models: await (await huggingFaceModule()).huggingFaceModels(secret, chatGPTFetch, provider.modelIds), message: 'Hugging Face model list updated.' };
    return providerApi().discover(provider, secret);
  }

  function applyBrowserProviderCatalog(provider, result) {
    provider.modelIds = result.models.map(model => model.id);
    provider.modelMeta = result.models;
    provider.lastError = '';
    if (result.planReport) Object.assign(provider, result.planReport);
  }

  function nativeDeviceAccountRuntime(style) {
    if (!deviceAccountRuntimes.has(style)) {
      const load = style === 'huggingface-oauth' ? huggingFaceModule().then(module => ({
        createSignIn: module.createHuggingFaceSignIn, createSessions: module.createHuggingFaceSessions, temporary: temporaryHuggingFaceCredentials,
        clientId: async () => module.registeredHuggingFaceClientId(await fetch(`/${module.HF_CLIENT_CONFIG}`, { cache: 'no-store' })
          .then(response => response.ok ? response.json() : null).catch(() => null))
      })) : grokModule().then(module => ({ createSignIn: module.createGrokSignIn, createSessions: module.createGrokSessions, temporary: temporaryGrokCredentials }));
      deviceAccountRuntimes.set(style, load.then(({ createSignIn, createSessions, temporary, clientId }) => ({
        signin: createSignIn(chatGPTFetch, id => requireUnlocked().providers.find(provider => provider.id === id)?.modelIds), clientId,
        temporary: createSessions({ read: id => temporary.get(id), write: (id, value) => temporary.set(id, value),
          remove: id => temporary.delete(id), fetcher: chatGPTFetch }),
        protected: createSessions({ read: id => window.HexiGridAndroidProviderKeys.get(id), write: (id, value) => window.HexiGridAndroidProviderKeys.put(id, value),
          remove: id => window.HexiGridAndroidProviderKeys.remove(id), fetcher: chatGPTFetch })
      })));
    }
    return deviceAccountRuntimes.get(style);
  }

  function providerLimits() {
    if (window.HexiGridProviderLimits) return Promise.resolve(window.HexiGridProviderLimits);
    providerLimitsPromise ||= import('/provider-limits.mjs');
    return providerLimitsPromise;
  }

  function googleWorkspaceRestoreAvailable(state) {
    return Boolean(googleWorkspaceOwner && googleWorkspaceOwner === window.HexiGridGoogle?.current()?.uid);
  }

  function canRestoreGoogleWorkspace(state) {
    return googleWorkspaceRestoreAvailable(state) && !state.localRestoreVersion && !state.agentProfileSync?.subject &&
      !state.workspaceAgentProfileSync?.subject && !state.workspaceAgentProfileSync?.disabledFor &&
      !Object.keys(initialState()).some(key => Array.isArray(state[key]) && !['activity', 'receipts'].includes(key) && state[key].length);
  }

  let validateAvatarModelBytes;

  function resolveMediaUrl(source) {
    if (!source?.startsWith('vault-media:')) return source;
    if (googleWorkspaceOwner && window.HexiGridGoogle?.current()?.uid !== googleWorkspaceOwner) return '';
    return vault().mediaUrl(source, validateAvatarModelBytes);
  }

  async function publicRooms(state, rooms = state.rooms) {
    if (!state.syncedFolderReviews) return rooms;
    const { roomsWithFolderReviews } = await import('/workspace-folder-review.mjs');
    return roomsWithFolderReviews(state, rooms);
  }

  async function publicState(state) {
    const files = new Map((state.privateFiles?.files || []).filter(file => file.area === 'media').map(file => [file.path, file]));
    const media = [];
    const models = new Map();
    for (const item of state.media || []) {
      const file = files.get(item.filename);
      if (!file || file.size !== item.size || !/^[a-f0-9]{64}$/.test(file.sha256) || !/^[a-z0-9-]+$/.test(item.id)) continue;
      const url = `vault-media:${item.id}/${file.sha256}`;
      if (item.type === 'avatar-model' && item.mimeType === 'model/gltf-binary') {
        models.set(item.id, { id: item.id, size: item.size, format: item.format || 'glb', vrmVersion: item.vrmVersion || '', url });
      } else if (item.type !== 'image' || !['image/png', 'image/jpeg', 'image/webp'].includes(item.mimeType)) continue;
      media.push({ id: item.id, type: item.type, mimeType: item.mimeType, size: item.size, prompt: item.prompt, createdAt: item.createdAt, model: item.model, url });
    }
    if (models.size && !validateAvatarModelBytes) ({ validateAvatarModelBytes } = await import('/avatar-model-bytes.mjs'));
    return {
      settings: { ...structuredClone(state.settings), auth: { configured: true, provider: 'browser-passcode' },
        sync: { ...state.settings.sync, googleWorkspaceRestoreAvailable: googleWorkspaceRestoreAvailable(state),
          canRestoreGoogleWorkspace: canRestoreGoogleWorkspace(state), agentProfilesEnabled: Boolean(state.agentProfileSync?.subject && state.agentProfileSync.subject === window.HexiGridGoogle?.current()?.uid),
          workspaceAgentProfilesEnabled: Boolean(googleWorkspaceOwner && state.workspaceAgentProfileSync?.subject === googleWorkspaceOwner) } },
      agents: structuredClone(state.agents).map(agent => ({ ...agent, avatarModel: models.get(agent.avatarModelId) || null })), rooms: await publicRooms(state), activity: structuredClone(state.activity), usage: structuredClone(state.usage),
      usageBudget: providerApi().usageBudgetFeedback(state.settings.tokenBudget7d, state.usage),
      bridge: { runnerInstalled: false, model: state.settings.model, port: null, supportedRunnerHarnesses: [], standaloneBrowser: true,
        roomProjectMemory: Boolean(window.HexiGridAndroidOwnerMemory?.normalizeRoomProject), modelCatalogError: '' },
      policyCatalog: { workModes, approvalProfiles, riskLevels: ['none', 'low', 'medium', 'high', 'critical'] }, modelCatalog: [], harnesses: [], harnessConnections: [],
      providers: state.providers.map(publicProvider), plugins: [], pluginPublishers: [], tasks: [], taskRuns: [], runnerProfiles: [], receipts: structuredClone(state.receipts),
      mcpServers: [], media, memories: structuredClone(state.memories), liveTranscripts: structuredClone(state.liveTranscripts || []), backupRecovery: { localRollbackAvailable: Boolean(vault().hasRestorePoint?.()) }, communicationDefaults: communicationDefaults(),
      security: { credentialVaultAvailable: true, localStateEncryption: 'browser-passcode-aes-256-gcm', secretFeaturesAvailable: true, standaloneBrowser: true, notice: window.HexiGridAndroidProviderKeys ? 'Local data is encrypted with your passcode. Provider keys are protected by Android Keystore.' : 'Provider keys and local data are encrypted in this browser with your passcode. The usable key exists only while this page is unlocked.' },
      guide: { steps: ['Create or unlock this browser vault.', 'Connect a direct cloud API or an on-device model.', 'Create an agent and assign a discovered model.', 'Send a test message and review its local receipt.'] }
    };
  }

  async function standaloneChatMemory(state, agent, room, latestUserMessage) {
    let skillText = '';
    const canRead = window.HexiGridChatWorkMode?.chatPermitsRead(room, state.settings.approvalPolicy) ?? true;
    const lineage = agent.continuityLineage;
    if (canRead && lineage?.activityState === 'active' && lineage.activeAgentId === agent.id &&
        state.agents.filter(item => item?.continuityLineage?.id === lineage.id && item.continuityLineage.activityState === 'active').length === 1) {
      const [skillSchema, skillContext] = await Promise.all([agentSkillSchema(), agentSkillContext()]);
      const currentSkills = skillSchema.listAgentSkills(state.agentSkills || [], { agentId: agent.id, lineageId: lineage.id });
      skillText = skillContext.buildAgentSkillContext(currentSkills, { agentId: agent.id, lineageId: lineage.id, query: String(latestUserMessage) });
    }
    const text = canRead ? (await window.HexiGridAndroidOwnerMemory?.roomFactContext?.(state, agent, room, latestUserMessage) || '') : '';
    const proposalInstruction = await window.HexiGridAndroidOwnerMemory?.proposalInstruction?.(room, agent);
    return { status: canRead ? (text ? 'available' : 'disabled') : 'denied', text, skillText, proposalInstruction };
  }

  async function completeAgent(state, agent, room, imageDataUrl = '', signal, trace = {}, discussionGuidance = '', dispatchGuard) {
    checkUsageBudget(state);
    const route = routeForModel(state, agent.model);
    if (!route && agent.model?.startsWith('provider:')) failure(409, unavailableProviderModel, { code: providerModelUnavailableCode });
    if (!route) throw new Error('Assign this agent a connected cloud model first.');
    assertAvailableAccountModel(state, route);
    const parent = (room.messages || []).findLast(message => message.role === 'user');
    if (parent && (parent.memoryProjectId || null) !== (room.memoryProjectId || null)) {
      failure(409, 'The chat’s Memory project changed. Send the message again.', { code: 'BROWSER_TURN_CHANGED' });
    }
    const memoryContext = await standaloneChatMemory(state, agent, room, parent?.content || '');
    signal?.throwIfAborted();
    const messages = window.HexiGridBrowserChat?.browserAgentMessages
      ? window.HexiGridBrowserChat.browserAgentMessages({ agent, room, settings: state.settings, memories: state.memories,
        memoryContext })
      : [{ role: 'system', content: `You are ${agent.name}. ${agent.instructions || ''}` }, ...room.messages
        .filter(message => message.role === 'user' || message.role === 'agent' && message.delivery !== 'completed-link')
        .slice(-18).map(message => ({ role: message.role === 'user' ? 'user' : 'assistant', content: message.content }))];
    if (discussionGuidance) {
      const systemMessage = messages.find(item => item.role === 'system');
      if (systemMessage && typeof systemMessage.content === 'string') systemMessage.content += `\n\n${discussionGuidance}`;
      else messages.unshift({ role: 'system', content: discussionGuidance });
    }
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
    return { ...await completeProviderWithUsage({ model: agent.model, agentId: agent.id, messages, source: 'direct-browser', signal, trace, dispatchGuard }), source: 'direct-browser' };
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

  async function reserveUsageRow({ model, agentId = null, inputText, maxOutputTokens, source, validate, signal, trace = {} }) {
    return serializeUsageReservation(async () => {
      signal?.throwIfAborted();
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
          signal?.throwIfAborted();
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

  async function reserveProviderUsage({ model, agentId, messages, source = 'direct-browser', signal, trace = {} }) {
    const inputText = messages.map(item => `${item.role || 'user'}\n${typeof item.content === 'string' ? item.content : '[non-text content]'}`).join('\n\n');
    return reserveUsageRow({ model, agentId, inputText, maxOutputTokens: 4096, source, signal, trace, validate: state => {
        const route = routeForModel(state, model);
        if (!route || route.provider.kind !== 'browser-cloud' || (Array.isArray(route.provider.capabilities) && !route.provider.capabilities.includes('chat'))) failure(400, 'Choose a connected direct API model with chat access.');
        assertAvailableAccountModel(state, route);
        const budget = providerApi().usageBudgetFeedback(state.settings.tokenBudget7d, state.usage);
        if (route.provider.apiStyle === 'chatgpt-plan' && (budget.limit != null || route.provider.maxOutputTokens !== undefined)) {
          failure(422, 'This ChatGPT plan connection cannot enforce an output-token limit. Select another model or clear the token limit.', { code: 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED' });
        }
        if (budget.limit !== null && messages.some(item => typeof item.content !== 'string')) {
          failure(422, 'The configured token limit cannot bound image or structured message input on this provider route. Remove it or clear the limit.');
        }
        return { maxOutputTokens: route.provider.maxOutputTokens ?? 4096 };
      } });
  }

  async function completeProviderWithUsage({ model, agentId = null, messages, source = 'direct-browser', signal, trace = {}, dispatchGuard }) {
    const initial = requireUnlocked();
    dispatchGuard?.(initial);
    const assigned = initial.agents.find(agent => agent.id === agentId && agent.model === model);
    if (assigned?.modelReasoningEffort) await checkedProviderEffort(initial, model, assigned.modelReasoningEffort);
    const reservation = await reserveProviderUsage({ model, agentId, messages, source, signal, trace });
    const dispatchStartedAt = Date.now();
    try {
      signal?.throwIfAborted();
      const route = routeForModel(requireUnlocked(), model);
      if (!route || route.provider.kind !== 'browser-cloud' || (Array.isArray(route.provider.capabilities) && !route.provider.capabilities.includes('chat'))) {
        failure(409, 'The selected provider route changed before dispatch. Refresh and retry.');
      }
      const secret = await providerSecret(route.provider);
      signal?.throwIfAborted();
      const current = requireUnlocked();
      dispatchGuard?.(current);
      if (dispatchGuard || usesAccountSignIn(route.provider.apiStyle)) {
        const activeProvider = routeForModel(current, model)?.provider;
        assertAvailableAccountModel(current, activeProvider && { provider: activeProvider, model: route.model });
        if (activeProvider?.credentialRef !== route.provider.credentialRef || activeProvider?.baseUrl !== route.provider.baseUrl) failure(409, 'The provider authorization changed before dispatch.');
      }
      const savedAgent = requireUnlocked().agents.find(agent => agent.id === agentId && agent.model === model);
      const options = { signal, reasoningEffort: savedAgent?.modelReasoningEffort || '', ...(reservation.reservationId ? { maxOutputTokens: reservation.outputTokenLimit } : {}) };
      const result = route.provider.apiStyle === 'chatgpt-plan'
        ? await (await chatGPTModule()).completeWithChatGPTPlan(secret, { ...options, model: route.model, input: messages, fetcher: chatGPTFetch })
        : await providerApi().complete(route.provider, secret, route.model, messages, options);
      signal?.throwIfAborted();
      const elapsedMs = Math.max(0, Date.now() - dispatchStartedAt);
      if (!reservation.reservationId) return { ...result, elapsedMs };
      const usage = await serializeUsageReservation(async () => {
        signal?.throwIfAborted();
        const latest = requireUnlocked();
        const row = settleBrowserUsage(latest, { reservationId: reservation.reservationId, model, agentId,
          inputTokens: result.inputTokens, outputTokens: result.outputTokens, outputText: result.content, elapsedMs });
        await save(latest);
        return row;
      });
      return { ...result, elapsedMs, usageRecorded: true, usageId: usage?.id || null };
    } catch (error) {
      if (reservation.reservationId) abandonBrowserUsage(reservation.reservationId);
      throw error;
    }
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
    const flow = deviceAccountKinds.get(pathname.slice('/api/providers/'.length));
    if (pathname.startsWith('/api/providers/') && flow && ['GET', 'POST'].includes(method)) {
      const supported = Boolean(window.HexiGridAndroidProviderKeys && window.HexiGridAndroidProviderHttp);
      if (!supported) {
        if (method === 'GET') return { available: false };
        failure(409, `Use the HexiGrid Android app to connect a ${flow.label} account on this device.`);
      }
      const generation = authGeneration;
      const runtime = await nativeDeviceAccountRuntime(flow.style);
      if (method === 'GET') return { available: !runtime.clientId || Boolean(await runtime.clientId()) };
      const body = bodyOf(options);
      if (generation !== authGeneration) failure(409, `The workspace changed before ${flow.label} sign-in.`);
      if (body.action === 'start') {
        if (body.providerId && !state.providers.some(provider => provider.id === body.providerId && provider.apiStyle === flow.style)) failure(404, `${flow.label} connection not found.`);
        const clientId = await runtime.clientId?.();
        if (generation !== authGeneration) failure(409, 'The workspace changed before sign-in.');
        return runtime.signin.start(generation, body.providerId, clientId);
      }
      if (body.action === 'cancel' && body.id) return runtime.signin.cancel(generation, body.id);
      if (body.action !== 'poll') failure(400, `Unknown ${flow.label} sign-in action.`);
      return runtime.signin.poll(generation, body.id, async (provider, credential, assertActive) => {
        const authorize = () => {
          assertActive();
          if (generation !== authGeneration) failure(409, 'The workspace changed before sign-in finished.');
        };
        authorize();
        const current = requireUnlocked();
        const previous = current.providers.find(item => item.id === provider.id);
        if (previous && previous.apiStyle !== flow.style) failure(409, 'A different provider already uses this connection ID.');
        const sessions = runtime[temporaryGoogleWorkspace ? 'temporary' : 'protected'];
        const credentialRef = `${provider.id}-${crypto.randomUUID()}`;
        await sessions.authorize(credentialRef, credential);
        let saved;
        try {
          await vault().writeProjection(latest => {
            const existing = latest.providers.find(item => item.id === provider.id);
            if (existing && existing.apiStyle !== flow.style || existing?.credentialRef !== previous?.credentialRef) failure(409, 'The saved account changed before sign-in finished.');
            saved = { ...existing, ...provider, kind: 'browser-cloud', credentialRef, createdAt: existing?.createdAt || provider.createdAt };
            delete saved.requiresLocalApproval;
            latest.providers = [...latest.providers.filter(item => item.id !== provider.id), saved];
            addReceipt(latest, { action: `provider:${provider.id}:connect`, capability: 'network_read', risk: 'medium', detail: `${flow.label} account authorized on this device.` });
            return latest;
          }, authorize);
        } catch (error) {
          await sessions.discard(credentialRef);
          throw error;
        }
        if (previous?.credentialRef) await sessions.discard(previous.credentialRef).catch(() => {});
        return publicProvider(saved);
      });
    }
    if (pathname === '/api/providers/chatgpt-signin' && ['GET', 'POST'].includes(method)) {
      const plugin = chatGPTPlugin();
      const supported = Boolean(plugin && window.HexiGridAndroidProviderKeys && window.HexiGridAndroidProviderHttp);
      if (!supported) {
        if (method === 'GET') return { available: false };
        failure(409, 'Use the HexiGrid Android app to connect a ChatGPT account on this device.');
      }
      const protocol = await chatGPTModule();
      const readRegisteredClient = async () => {
        const config = await fetch(`/${protocol.CHATGPT_CLIENT_CONFIG}`, { cache: 'no-store' })
          .then(response => response.ok ? response.json() : null).catch(() => null);
        return protocol.registeredChatGPTClientId(config);
      };
      if (method === 'GET') return { available: true };
      const body = bodyOf(options);
      const generation = authGeneration;
      if (body.action === 'start') {
        if (chatGPTAttempt && (!chatGPTAttempt.pending || Date.now() < chatGPTAttempt.pending.expiresAt)) failure(409, 'Finish or cancel the current ChatGPT sign-in first.');
        const saved = state.providers.find(item => item.id === body.providerId && item.apiStyle === protocol.CHATGPT_PLAN_STYLE);
        if (body.providerId && (!saved || (!saved.credentialRef && !protocol.chatGPTWorkspaceReference(saved)))) {
          failure(404, 'This saved connection cannot identify its workspace. Connect the account again and choose it in the agent profile.');
        }
        const attempt = { generation, previousId: saved?.id };
        chatGPTAttempt = attempt;
        try {
          const previous = saved?.credentialRef && await (await chatGPTCredentials()).registration(saved.credentialRef);
          const registeredClientId = !previous && await readRegisteredClient();
          if (generation !== authGeneration) failure(409, 'The workspace changed before ChatGPT sign-in opened.');
          const next = await protocol.beginChatGPTAuthorization({ ...await plugin.prepare(), previous, registeredClientId });
          if (generation !== authGeneration) failure(409, 'The workspace changed before ChatGPT sign-in opened.');
          attempt.pending = next.pending;
          await plugin.open({ url: next.url });
          return { id: next.pending.state, expiresAt: next.pending.expiresAt };
        } catch (error) {
          if (chatGPTAttempt === attempt) {
            await plugin.cancel().catch(() => {});
            chatGPTAttempt = undefined;
          }
          throw error;
        }
      }
      const attempt = chatGPTAttempt;
      if (!attempt?.pending || attempt.generation !== generation || body.id !== attempt.pending.state) failure(409, 'Start a new ChatGPT sign-in on this workspace.');
      if (body.action === 'cancel') { chatGPTAttempt = undefined; await plugin.cancel(); return { cancelled: true }; }
      if (body.action !== 'poll') failure(400, 'Unknown ChatGPT sign-in action.');
      if (attempt.finishing) return { pending: true };
      attempt.finishing = true;
      let callback;
      let updatingId;
      try {
        ({ callback } = await plugin.poll());
        if (!callback) return { pending: true };
        const session = await protocol.finishChatGPTAuthorization(attempt.pending, callback, chatGPTFetch);
        if (generation !== authGeneration || chatGPTAttempt !== attempt) failure(409, 'ChatGPT sign-in was cancelled or the workspace changed.');
        const previous = protocol.chatGPTConnectionForAuthorization(requireUnlocked().providers, session, attempt.previousId);
        const previousCredentialRef = previous?.credentialRef;
        const models = await protocol.readChatGPTPlanModels(session.accessToken, chatGPTFetch);
        if (generation !== authGeneration || chatGPTAttempt !== attempt) failure(409, 'ChatGPT sign-in was cancelled or the workspace changed.');
        const sessions = await chatGPTCredentials();
        const assertActive = current => {
          if (generation !== authGeneration || chatGPTAttempt !== attempt) failure(409, 'ChatGPT sign-in was cancelled or the workspace changed.');
          const active = protocol.chatGPTConnectionForAuthorization(current.providers, session, attempt.previousId);
          if (active?.id !== previous?.id || active?.credentialRef !== previousCredentialRef) {
            failure(409, 'The ChatGPT connection changed while signing in. Start again.');
          }
          return active;
        };
        assertActive(requireUnlocked());
        const connection = protocol.chatGPTConnectionRecord(previous?.id || session.workspaceRef || id('provider'), session, models, now());
        if (chatGPTUpdates.has(connection.id)) failure(409, 'Wait for the account update, then sign in again.');
        updatingId = connection.id;
        chatGPTUpdates.add(updatingId);
        const credentialRef = previousCredentialRef || `chatgpt-${crypto.randomUUID()}`;
        let provider;
        await sessions.authorize(credentialRef, session, () =>
          vault().writeProjection(current => {
            const active = assertActive(current);
            provider = { ...active, ...connection, kind: 'browser-cloud', createdAt: active?.createdAt || connection.createdAt, credentialRef };
            delete provider.requiresLocalApproval;
            current.providers = [...current.providers.filter(item => item !== active), provider];
            addReceipt(current, { action: `provider:${provider.id}:${previous ? 'reconnect' : 'connect'}`, capability: 'network_read', risk: 'medium', detail: 'ChatGPT account authorized on this device.' });
            return current;
          }, assertActive));
        return { provider: publicProvider(provider) };
      } finally {
        if (updatingId) chatGPTUpdates.delete(updatingId);
        if (chatGPTAttempt === attempt) {
          if (callback) chatGPTAttempt = undefined;
          else attempt.finishing = false;
        }
      }
    }
    if (pathname === '/api/providers' && method === 'POST') {
      const body = bodyOf(options);
      if (body.apiStyle === 'chatgpt-plan') failure(400, 'New ChatGPT plan connections are unavailable.');
      if (deviceAccountsByStyle.has(body.apiStyle)) failure(400, 'Use the provider’s account sign-in.');
      const maxOutputTokens = body.maxOutputTokens;
      if (maxOutputTokens !== undefined && (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 32768)) failure(400, 'Output token limit must be an integer from 1 to 32768.');
      const maxInputTokens = body.maxInputTokens;
      if (maxInputTokens !== undefined && (!Number.isSafeInteger(maxInputTokens) || maxInputTokens < 1 || maxInputTokens > 1000000)) failure(400, 'Input-context token limit must be an integer from 1 to 1000000.');
      const baseUrl = providerApi().cleanUrl(body.baseUrl);
      const config = { name: clean(body.name, 'Cloud provider').slice(0, 80), baseUrl, apiStyle: clean(body.apiStyle, 'openai-chat'), ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }), ...(maxInputTokens === undefined ? {} : { maxInputTokens }), local: new URL(baseUrl).hostname === '127.0.0.1' };
      const secret = String(body.apiKey || '').slice(0, 4000);
      if (providerRequiresKey(config.baseUrl) && !secret.trim()) failure(400, 'Paste this service’s API key before connecting. Its public model list does not verify chat access.');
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
      const oauth = usesAccountSignIn(provider.apiStyle);
      if (!oauth && (state.settings.model.startsWith(prefix) || state.agents.some((agent) => agent.model?.startsWith(prefix)))) failure(409, 'Choose another model for agents and the default before removing this provider.');
      if (oauth) {
        const chatGPT = provider.apiStyle === 'chatgpt-plan';
        if (chatGPT && chatGPTUpdates.has(provider.id)) failure(409, 'Wait for the account update, then disconnect.');
        if (chatGPT) chatGPTUpdates.add(provider.id);
        try {
          const generation = authGeneration;
          const credentialRef = provider.credentialRef;
          const sessions = chatGPT ? await chatGPTCredentials() : (await nativeDeviceAccountRuntime(provider.apiStyle))[temporaryGoogleWorkspace ? 'temporary' : 'protected'];
          const assertCurrent = current => {
            const item = current.providers.find(row => row.id === provider.id && row.apiStyle === provider.apiStyle);
            if (generation !== authGeneration || !item || item.credentialRef !== credentialRef) failure(409, 'The account changed before disconnecting.');
            return item;
          };
          let saved;
          await vault().writeProjection(current => {
            saved = assertCurrent(current);
            delete saved.credentialRef;
            saved.enabled = false;
            saved.requiresLocalApproval = true;
            saved.lastError = '';
            addReceipt(current, { action: `provider:${provider.id}:disconnect`, capability: 'network_read', risk: 'medium', detail: 'Account authorization was removed from this device.' });
            return current;
          }, assertCurrent);
          const remoteRevoked = !credentialRef || await sessions.disconnect(credentialRef);
          return { ok: true, remoteRevoked, provider: publicProvider(saved) };
        } finally {
          if (chatGPT) chatGPTUpdates.delete(provider.id);
        }
      }
      state.providers = state.providers.filter((item) => item.id !== provider.id);
      addReceipt(state, { action: `provider:${provider.id}:disconnect`, capability: 'network_read', risk: 'medium', detail: `${provider.name} and its encrypted browser credential were removed.` });
      await save(state);
      if (provider.credentialRef) await deviceProviderKeys()?.remove(provider.credentialRef);
      return { ok: true, remoteRevoked: true };
    }
    if (method === 'PUT' && match[2] === 'key') {
      if (provider.apiStyle === 'chatgpt-plan') failure(409, 'This connection uses ChatGPT sign-in.');
      if (deviceAccountsByStyle.has(provider.apiStyle)) failure(409, 'This connection uses account sign-in.');
      provider.secret = String(bodyOf(options).apiKey || '').slice(0, 4000);
      if (!provider.secret && provider.credentialRef) provider.clearDeviceKey = true;
      if (provider.requiresLocalApproval && provider.secret.trim()) {
        provider.enabled = true;
        delete provider.requiresLocalApproval;
      }
      addReceipt(state, { action: `provider:${provider.id}:credential`, capability: 'network_read', risk: 'high', detail: `${provider.name} browser credential was ${provider.secret ? 'replaced' : 'removed'}.` });
      await save(state); return { provider: publicProvider(provider) };
    }
    if (method === 'POST' && match[2] === 'test') {
      const accountSignIn = usesAccountSignIn(provider.apiStyle);
      if (accountSignIn && !provider.credentialRef) {
        failure(409, 'Connect this account on this device before refreshing models.');
      }
      const chatGPT = provider.apiStyle === 'chatgpt-plan';
      if (chatGPT && chatGPTUpdates.has(provider.id)) failure(409, 'This account is already updating.');
      if (chatGPT) chatGPTUpdates.add(provider.id);
      const generation = stateSessions.get(state);
      const commit = async change => {
        if (!accountSignIn) { change(state, provider); await save(state); return; }
        await vault().writeProjection(current => {
          const target = current.providers.find(item => item.id === provider.id && item.apiStyle === provider.apiStyle &&
            item.credentialRef === provider.credentialRef && item.baseUrl === provider.baseUrl);
          if (!target) failure(409, 'The saved connection changed during the check.');
          change(current, target);
          return current;
        }, current => {
          if (generation !== authGeneration || current.localRestoreVersion !== state.localRestoreVersion) failure(409, 'The workspace changed during the check.');
        }, undefined, { queueIfBusy: true });
      };
      try {
        if (provider.requiresLocalApproval && providerRequiresKey(provider.baseUrl)) {
          failure(409, 'Add this provider’s API key on this device first.');
        }
        let result;
        try { result = await discoverBrowserProvider(provider, { force: chatGPT }); }
        catch (error) {
          let checkedProvider;
          await commit((_, target) => {
            target.lastError = error.message;
            target.lastCheckedAt = now();
            checkedProvider = publicProvider(target);
          });
          failure(error.status || 502, error.message, { provider: checkedProvider });
        }
        let checkedProvider;
        await commit((current, target) => {
          applyBrowserProviderCatalog(target, result);
          target.lastCheckedAt = now();
          if (target.requiresLocalApproval) {
            target.enabled = true;
            delete target.requiresLocalApproval;
          }
          checkedProvider = publicProvider(target);
          addReceipt(current, { action: `provider:${target.id}:test`, capability: 'network_read', risk: 'medium', detail: result.message });
        });
        return { ok: true, message: result.message, models: result.models.map(model => model.id), provider: checkedProvider };
      } finally {
        if (chatGPT) chatGPTUpdates.delete(provider.id);
      }
    }
    return null;
  }

  async function workspaceAuthStatus() {
    const scope = androidWorkspaceScope();
    await vault().selectWorkspace?.(scope);
    const status = await vault().status();
    return { configured: status.configured, authenticated: status.unlocked, lockPin: status.pinProtected === true,
      temporary: temporaryGoogleWorkspace,
      googleWorkspace: Boolean(scope), localWorkspaceAvailable: Boolean(scope && await vault().hasLocalWorkspace()),
      provider: status.pinProtected ? 'android-pin' : 'browser-passcode', googleAvailable: false, standaloneBrowser: true };
  }

  async function request(input, options = {}) {
    active = true;
    const url = new URL(input, location.origin);
    const pathname = url.pathname;
    const method = String(options.method || 'GET').toUpperCase();

    if (pathname === '/api/system/identity') return { product: 'hexigrid', version: '0.0.1', instanceId: 'standalone-browser', scheme: location.protocol.replace(':', ''), developmentFreshStart: false, standaloneBrowser: true };
    if (pathname === '/api/auth/status' && method === 'GET') return workspaceAuthStatus();
    if (pathname === '/api/auth/workspace' && method === 'POST') {
      const google = window.HexiGridGoogle;
      const prefs = window.HexiGridPreferences;
      const body = bodyOf(options);
      const local = body?.local === true;
      const temporary = !local && body?.temporary === true;
      if (!prefs || (!google?.native && !(window.hexigridGuest && temporary))) {
        failure(400, 'This session cannot open that Google workspace.');
      }
      const uid = google.current()?.uid;
      if (!local && !uid) failure(401, 'Continue with Google first.');
      const status = await workspaceAuthStatus();
      if (status.authenticated || pinOperation || closingWorkspace) failure(409, 'Lock this workspace before switching.');
      if (temporary) {
        const generation = invalidateWorkspaceSession();
        pinOperation = true;
        temporaryGoogleWorkspace = true;
        try {
          await vault().selectWorkspace('temporary');
          if (generation !== authGeneration || google.current()?.uid !== uid) failure(401, 'The Google account changed.');
          await vault().setup(crypto.randomUUID(), initialState());
          if (generation !== authGeneration || google.current()?.uid !== uid) failure(401, 'The Google account changed.');
          googleWorkspaceOwner = uid;
          return await workspaceAuthStatus();
        } catch (error) {
          vault().lock();
          closeTemporaryWorkspace();
          throw error;
        } finally { pinOperation = false; }
      }
      const scope = local ? '' : await hashText(uid);
      if (!local && google.current()?.uid !== uid) failure(401, 'The Google account changed. Sign in again.');
      invalidateWorkspaceSession();
      closeTemporaryWorkspace();
      prefs.setItem(androidWorkspacePreference, scope);
      return workspaceAuthStatus();
    }
    if (pathname === '/api/auth/setup' && method === 'POST') {
      if (androidWorkspaceScope()) failure(423, 'Set up the Google workspace with a PIN.');
      const password = String(bodyOf(options).password || '');
      await vault().setup(password, initialState());
      return { ok: true, auth: { configured: true, authenticated: true, provider: 'browser-passcode' }, recoveryNotice: 'There is no recovery backdoor. Keep this passcode safe.' };
    }
    if (pathname === '/api/auth/login' && method === 'POST') {
      if (androidWorkspaceScope() || (await vault().status()).pinProtected) failure(423, 'Unlock HexiGrid with your PIN.');
      await vault().unlock(String(bodyOf(options).password || ''));
      return { ok: true, auth: { configured: true, authenticated: true, provider: 'browser-passcode' } };
    }
    if (pathname === '/api/auth/pin' && ['PUT', 'POST'].includes(method)) {
      const google = window.HexiGridGoogle;
      const uid = google?.current()?.uid;
      if (!google?.native || !uid || window.HexiGridPreferences?.getItem('hexigrid-signed-out') === 'yes') failure(401, 'Continue with Google before unlocking this workspace.');
      const generation = authGeneration;
      const scope = androidWorkspaceScope();
      if (scope && await hashText(uid) !== scope) failure(401, 'Continue with the Google account linked to this workspace.');
      await vault().selectWorkspace?.(scope);
      const status = await vault().status();
      if (generation !== authGeneration) failure(401, 'The sign-in session changed. Try again.');
      const create = method === 'PUT';
      if (create ? status.configured : !status.pinProtected) failure(409, 'This workspace uses a different unlock method.');
      const pin = bodyOf(options)?.pin;
      if (typeof pin !== 'string' || !/^\d{4,12}$/.test(pin)) failure(400, 'Use a PIN of 4 to 12 digits.');
      if (pinOperation) failure(409, 'Wait for the current PIN request to finish.');
      const current = () => generation === authGeneration && google.current()?.uid === uid;
      pinOperation = true;
      try {
        const key = await google.workspaceKey(pin, create);
        if (!current()) failure(401, 'The sign-in session changed. Try again.');
        if (create) await vault().setup(key, initialState(), { pinProtected: true });
        else await vault().unlock(key);
        if (!current()) {
          vault().lock();
          failure(401, 'The sign-in session changed. Try again.');
        }
        googleWorkspaceOwner = scope ? uid : null;
        return { ok: true };
      } finally { pinOperation = false; }
    }
    if ((pathname === '/api/auth/logout' || pathname === '/api/auth/lock') && method === 'POST') {
      if (closingWorkspace) failure(409, 'This workspace is already closing.');
      closingWorkspace = true;
      const temporary = temporaryGoogleWorkspace;
      try {
        invalidateWorkspaceSession();
        googleWorkspaceOwner = null;
        if (temporary) vault().lock();
        window.HexiGridOnDevice?.unload?.();
        if (window.HexiGridAndroidProviderHttp || window.HexiGridAndroidCall) {
          const closeMedia = window.HexiGridLiveCall?.closeWorkspaceMedia || window.HexiGridAndroidCall?.stop;
          try { await closeMedia?.(); } catch { /* Lock even if Android is already closing. */ }
        }
      } finally {
        try {
          if (temporary) closeTemporaryWorkspace();
          else vault().lock();
        } finally { closingWorkspace = false; }
      }
      return { ok: true };
    }

    let state = requireUnlocked();
    if (pathname === '/api/agent-profile-sync/key' && ['GET', 'PUT'].includes(method)) {
      const google = window.HexiGridGoogle;
      const subject = google?.current()?.uid;
      if (!subject || options.headers?.['x-hexigrid-agent-sync-subject'] !== subject) {
        failure(403, 'Unlock the linked Google workspace on this device to access its sync password.');
      }
      const { accessAgentProfileSyncKey } = await import('/agent-profile-sync.mjs');
      const currentWorkspace = () => {
        if (google.current()?.uid !== subject) failure(403, 'The Google account changed.');
        return requireUnlocked();
      };
      const keys = google.native && deviceProviderKeys();
      try {
        return await accessAgentProfileSyncKey({ currentWorkspace, subject, request: method === 'PUT' ? bodyOf(options) || {} : null,
          vault: keys && { get: ref => keys.get(ref).catch(() => ''), set: keys.put, remove: keys.remove },
        });
      } catch (error) {
        failure(error.status || 503, error.status ? error.message : 'Protected agent sync password storage is unavailable.');
      }
    }
    if (pathname === '/api/agent-profile-sync' && ['GET', 'PUT', 'DELETE'].includes(method)) {
      const subject = window.HexiGridGoogle?.current()?.uid;
      if (!subject) failure(403, 'Sign in with Google to review agent profile sync.');
      const requestedSubject = options.headers?.['x-hexigrid-agent-sync-subject'];
      if (requestedSubject !== undefined && requestedSubject !== subject) failure(403, 'This workspace is linked to a different Google account.');
      const { agentProfileSyncField, agentProfileSyncKeyRef, readAgentProfileSync, writeAgentProfileSync } = await import('/agent-profile-sync.mjs');
      const managed = options.headers?.['x-hexigrid-workspace-profile-sync'] === '1';
      const field = agentProfileSyncField(managed);
      const authorize = () => {
        if (window.HexiGridGoogle?.current()?.uid !== subject) failure(403, 'The Google account changed.');
        if (managed && googleWorkspaceOwner !== subject) failure(403, 'Open this account’s Google workspace first.');
      };
      authorize();
      if (method === 'GET') return readAgentProfileSync(requireUnlocked(), subject, managed);
      const request = bodyOf(options);
      const disable = method === 'DELETE' || request?.disable === true;
      const at = now();
      const version = crypto.randomUUID();
      const createAgent = profile => ({
        avatar: profile.name.slice(0, 1).toUpperCase(), avatarImage: '', accountLabel: 'This device',
        transport: 'browser', model: '', status: 'local_ready', createdAt: at,
        useGlobalCommunication: true, useMemories: true, learnFromConversations: false,
      });
      try {
        let syncKey;
        await vault().writeProjection(current => {
          if (method === 'DELETE' && !managed && !current[field]?.subject) return current;
          if (disable && !managed) syncKey = agentProfileSyncKeyRef(current, current.agentProfileSync?.subject);
          const change = method === 'DELETE' ? { expectedVersion: current[field]?.version ?? null, disable: true } : request;
          const createLineage = window.HexiGridAndroidOwnerMemory?.createLineage;
          const createMemoryLineage = createLineage && ((agentId, lineageId) => createLineage(agentId, at, lineageId));
          return writeAgentProfileSync(current, { subject, request: change, createAgent, createMemoryLineage, version, at, managed });
        }, authorize);
        if (syncKey && window.HexiGridGoogle?.native) await deviceProviderKeys()?.remove(syncKey);
        return disable ? { enabled: false, version: requireUnlocked()[field]?.version ?? null, checkpoint: null } : readAgentProfileSync(requireUnlocked(), subject, managed);
      } catch (error) {
        const status = error.status || (error.code?.startsWith('AGENT_PROFILE_SYNC_') ? 409 : 400);
        failure(status, error.message, { code: error.code, approvalRequired: error.code === 'AGENT_PROFILE_SYNC_APPROVAL_REQUIRED' });
      }
    }
    if (deviceProviderKeys() && state.providers?.some(provider => provider.secret)) {
      providerMigration ||= save(state).finally(() => { providerMigration = null; });
      await providerMigration;
      state = requireUnlocked();
    }
    const localTurnContext = pathname.match(/^\/api\/agents\/([^/]+)\/memory-turn-context$/);
    if (localTurnContext && method === 'POST' && window.HexiGridAndroidOwnerMemory?.roomFactContext) {
      const body = bodyOf(options);
      const agent = state.agents.find(item => item.id === decodeURIComponent(localTurnContext[1]));
      const room = state.rooms.find(item => item.id === body.roomId);
      const parent = room?.messages.findLast(item => item.role === 'user');
      if (!agent || !room || room.archived || !room.agentIds.includes(agent.id) || !parent || parent.id !== body.parentMessageId ||
          (parent.memoryProjectId || null) !== (room.memoryProjectId || null)) {
        failure(409, 'The chat or its Memory project changed. Send the message again.', { code: 'BROWSER_TURN_CHANGED' });
      }
      const memoryContext = await standaloneChatMemory(state, agent, room, parent.content);
      const current = requireUnlocked();
      const currentRoom = current.rooms.find(item => item.id === room.id);
      if (current.localRestoreVersion !== state.localRestoreVersion || current.ownerMemoryVersion !== state.ownerMemoryVersion ||
          current.chatModeRevision !== state.chatModeRevision || current.settings.approvalPolicy !== state.settings.approvalPolicy ||
          !currentRoom || currentRoom.archived || currentRoom.memoryProjectId !== room.memoryProjectId ||
          !currentRoom.agentIds.includes(agent.id) || currentRoom.messages.findLast(item => item.role === 'user')?.id !== parent.id) {
        failure(409, 'The chat or its saved Memory changed. Send the message again.', { code: 'BROWSER_TURN_CHANGED' });
      }
      return { memoryContext, relevanceQuery: parent.content, skillText: memoryContext.skillText };
    }
    if (window.HexiGridAndroidOwnerMemory) {
      const result = await window.HexiGridAndroidOwnerMemory.request({ url, method, options, state,
        save: () => save(state), addActivity: (kind, detail) => addActivity(state, kind, detail),
        addReceipt: values => addReceipt(state, values),
        writeMemory: (project, authorize, receipt, activity) => vault().writeProjection(current => {
          const next = project(current);
          addReceipt(next, receipt);
          if (activity) addActivity(next, activity.kind, activity.detail);
          return next;
        }, authorize),
      });
      if (result !== null) return result;
    }
    const evaluationResult = await handleEvaluations(pathname, method, options, state);
    if (evaluationResult !== null) return evaluationResult;
    if (pathname.startsWith('/api/workspace/') && window.HexiGridAndroidWorkspace) {
      if ((pathname === '/api/workspace/file' && method === 'PUT') || (pathname === '/api/workspace/file-copy' && method === 'POST')) {
        if (state.settings.approvalPolicy === 'ask' && bodyOf(options).approved !== true) {
          failure(409, 'Approve saving this workspace file.', { approvalRequired: true });
        }
      }
      if (pathname === '/api/workspace/tree' && method === 'GET') return handleWorkspaceDocument(url, method, options, state);
      if (pathname === '/api/workspace/file' && ['GET', 'PUT'].includes(method)) {
        const path = method === 'PUT' ? bodyOf(options)?.path : url.searchParams.get('path');
        if (!path?.startsWith?.('/@phone/')) return handleWorkspaceDocument(url, method, options, state);
      }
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
      const snapshot = await publicState(state);
      // The Link panel refreshes connections independently. An optional native
      // service can be slow or unavailable even after the local vault unlocks.
      snapshot.agentLinks = [];
      return snapshot;
    }
    if (pathname === '/api/agent-action-records' && method === 'GET') return { receipts: state.receipts || [] };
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
    const phoneStop = method === 'POST' && /^\/api\/rooms\/([^/]+)\/stop$/.exec(pathname);
    const phoneStopBody = phoneStop && bodyOf(options);
    const localReplyStop = phoneStop && (phoneStopBody.onOtherDevice === true || roomTurns.has(phoneStop[1]) || state.rooms.some(room => room.id === phoneStop[1] &&
      room.replyChain?.runner === 'standalone-cloud' && room.replyChain.requestId === phoneStopBody.requestId));
    if (!localReplyStop && (pathname === '/api/agent-links' || /^\/api\/agent-links\//.test(pathname) || /^\/api\/rooms\/[^/]+\/(?:turns|stop)$/.test(pathname))) {
      const phoneLink = await androidAgentLink();
      if (phoneLink) {
        const result = await phoneLink.request(pathname, method, options, state, () => save(state), requireUnlocked);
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
    if (pathname === '/api/rooms' && method === 'GET') return { rooms: await publicRooms(state) };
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
      if (Object.hasOwn(patch, 'workspaceTheme') && !/^[a-z-]{1,40}$/.test(typeof patch.workspaceTheme === 'string' ? patch.workspaceTheme : '')) {
        failure(400, 'Choose a valid appearance theme.');
      }
      if (Object.hasOwn(patch, 'hiddenCallContacts')) {
        if (!Array.isArray(patch.hiddenCallContacts) || patch.hiddenCallContacts.some(id => typeof id !== 'string' ||
          (!state.agents.some(agent => agent.id === id) && !(state.agentLinks || []).some(link => link.id === id)))) throw new Error('Phonebook contacts must identify existing agent profiles.');
        patch.hiddenCallContacts = [...new Set(patch.hiddenCallContacts)];
      }
      const goalChanged = Object.hasOwn(patch, 'activeGoal');
      const activeGoal = goalChanged ? setStandaloneWorkspaceGoal(state.settings, patch.activeGoal) : state.settings.activeGoal;
      state.settings = { ...state.settings, ...patch, owner: { ...state.settings.owner, ...(patch.owner || {}) }, activeGoal,
        goalHistory: Array.isArray(state.settings.goalHistory) ? state.settings.goalHistory : [],
        subagents: { ...state.settings.subagents, ...(patch.subagents || {}) }, communicationGuide: patch.communicationGuide ? { ...state.settings.communicationGuide, ...patch.communicationGuide } : state.settings.communicationGuide };
      await save(state); return { settings: (await publicState(state)).settings };
    }
    if (pathname === '/api/models/refresh' && method === 'POST') {
      const errors = [];
      for (const provider of state.providers.filter((item) => item.kind === 'browser-cloud' && item.enabled !== false)) {
        try { applyBrowserProviderCatalog(provider, await discoverBrowserProvider(provider)); }
        catch (error) { provider.lastError = error.message; errors.push(`${provider.name}: ${error.message}`); }
      }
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

    function standaloneVoiceProfile(voice, previous = {}) {
      const bound = (value, min, max) => typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : 1;
      const callingEnabled = typeof voice.callingEnabled === 'boolean' ? voice.callingEnabled : previous.callingEnabled;
      return {
        engine: voice.engine === 'provider' ? 'provider' : 'browser',
        voiceName: clean(voice.voiceName).slice(0, 200),
        providerId: clean(voice.providerId).slice(0, 120),
        model: clean(voice.model).slice(0, 240),
        voiceId: clean(voice.voiceId).slice(0, 200),
        rate: bound(voice.rate, .5, 2),
        pitch: bound(voice.pitch, 0, 2),
        volume: bound(voice.volume, 0, 1),
        ...(typeof callingEnabled === 'boolean' ? { callingEnabled } : {}),
      };
    }
    if (pathname === '/api/agents' && method === 'POST') {
      const body = bodyOf(options); const name = clean(body.name, `Agent ${state.agents.length + 1}`);
      const voice = body.voiceProfile && typeof body.voiceProfile === 'object' ? body.voiceProfile : {};
      const agent = { id: id('agent'), name, accountLabel: clean(body.accountLabel, 'Standalone browser'), avatar: clean(body.avatar, name[0]?.toUpperCase() || 'A'), avatarImage: clean(body.avatarImage), color: clean(body.color, '#8d7dff'), status: 'local_ready', transport: 'browser', harness: '', ilandsAgentId: '', externalEmail: cleanEmail(body.externalEmail), runnerHome: '', workspacePath: '', personality: clean(body.personality), specialties: normalizeSpecialties(body.specialties ?? []), instructions: clean(body.instructions), rules: clean(body.rules), model: clean(body.model, state.settings.model), useGlobalCommunication: body.useGlobalCommunication !== false, voiceProfile: standaloneVoiceProfile(voice), tags: Array.isArray(body.tags) ? body.tags.slice(0, 12) : [], createdAt: now(), updatedAt: now() };
      agent.appearanceDescription = typeof body.appearanceDescription === 'string' ? clean(body.appearanceDescription).slice(0, 600) : '';
      if (body.modelReasoningEffort !== undefined) agent.modelReasoningEffort = await checkedProviderEffort(state, agent.model, body.modelReasoningEffort);
      const lineage = window.HexiGridAndroidOwnerMemory?.createLineage?.(agent.id, agent.createdAt);
      if (lineage) agent.continuityLineage = lineage;
      state.agents.push(agent); addActivity(state, 'agent', `${agent.name} was added to this browser.`); await save(state); return { agent };
    }
    const duplicate = pathname.match(/^\/api\/agents\/([^/]+)\/duplicate$/);
    if (duplicate && method === 'POST') {
      const source = state.agents.find(item => item.id === duplicate[1]);
      if (!source) failure(404, 'Agent not found.');
      const agentId = id('agent');
      const createdAt = now();
      const continuityLineage = window.HexiGridAndroidOwnerMemory?.createLineage?.(agentId, createdAt) || null;
      const agent = { ...source, id: agentId, continuityLineage, name: `${source.name} copy`, externalEmail: '', createdAt, updatedAt: createdAt };
      state.agents.push(agent);
      await save(state);
      return { agent };
    }
    const profileDraft = pathname.match(/^\/api\/agents\/([^/]+)\/profile-draft$/);
    if (profileDraft && method === 'PATCH') {
      const body = bodyOf(options);
      if (!window.HexiGridChatProfile) failure(503, 'Chat profile review is unavailable. Reload HexiGrid and try again.');
      const { assertChatProfileReview, chatProfileReceipt, nextChatProfileRevision } = window.HexiGridChatProfile;
      const agentId = profileDraft[1];
      const authorize = current => assertChatProfileReview(current, agentId, body);
      await vault().writeProjection(current => {
        const agent = authorize(current);
        Object.assign(agent, body.changes, { updatedAt: nextChatProfileRevision(agent.updatedAt) });
        addReceipt(current, { ...chatProfileReceipt, agentId });
        return current;
      }, authorize);
      return { ok: true };
    }
    const avatarMatch = pathname.match(/^\/api\/agents\/([^/]+)\/avatar-model$/);
    if (avatarMatch && ['POST', 'DELETE'].includes(method)) {
      const agentId = avatarMatch[1];
      if (!state.agents.some(row => row.id === agentId)) failure(404, 'Agent not found.');
      const { projectWorkspaceMedia, workspaceMediaRecord, prepareWorkspaceMedia, updateVaultMedia } = await import('/workspace-media.mjs');
      const body = bodyOf(options);
      const key = 'avatar:' + agentId;
      const before = projectWorkspaceMedia(state)[key] || null;
      let after = null;
      let data = '';
      if (method === 'POST') {
        const match = /^data:model\/gltf-binary;base64,([A-Za-z0-9+/=]+)$/.exec(body.modelData);
        if (!match || match[1].length > 4 * Math.ceil(64 * 1024 * 1024 / 3)) failure(400, 'Choose a self-contained GLB or VRM under 64 MB.');
        data = match[1];
        const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : window.HexiGridBrowserCrypto.base64ToBytes(data);
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        const file = { size: bytes.length, sha256: Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') };
        after = workspaceMediaRecord({ id: id('avatar-model'), size: file.size, type: 'avatar-model', mimeType: 'model/gltf-binary', createdAt: new Date().toISOString() }, file, agentId);
        if (!after) failure(400, 'Invalid avatar model.');
      } else if (body.approved !== true) failure(409, 'Confirm removal of the saved 3D avatar.', { approvalRequired: true });
      const changes = [{ key, before, after }];
      const prepared = await prepareWorkspaceMedia(changes, after ? { [after.sha256]: data } : {});
      const owner = googleWorkspaceOwner;
      await vault().writeProjection(current => {
        updateVaultMedia(current, changes, prepared);
        current.ownerMemoryVersion = crypto.randomUUID();
        addReceipt(current, { agentId, action: after ? 'avatar_model_save' : 'avatar_model_remove', capability: 'conversation',
          risk: 'medium', status: 'completed', source: 'owner', detail: after ? 'Saved a 3D avatar locally.' : 'Removed the saved 3D avatar.' });
        return current;
      }, () => { if (owner && (googleWorkspaceOwner !== owner || window.HexiGridGoogle?.current()?.uid !== owner)) failure(403, 'The workspace changed.'); });
      const updated = await publicState(requireUnlocked());
      return { agent: updated.agents.find(row => row.id === agentId), receipt: updated.receipts[0] };
    }
    const agentMatch = pathname.match(/^\/api\/agents\/([^/]+)$/);
    if (agentMatch) {
      const agent = state.agents.find((item) => item.id === agentMatch[1]); if (!agent) failure(404, 'Agent not found.');
      if (method === 'PATCH') {
        const patch = bodyOf(options);
        if (Object.hasOwn(patch, 'continuityLineage') || Object.hasOwn(patch, 'memoryLineageId')) failure(400, 'Memory history cannot be assigned through a profile edit.');
        const requestedEffort = patch.modelReasoningEffort;
        if (typeof patch.model === 'string' && patch.model !== agent.model && patch.model.startsWith('provider:')) {
          const provider = state.providers.find(item => item.modelIds?.some(modelId => patch.model === `provider:${item.id}:${modelId}`));
          if (!provider?.enabled || provider.requiresLocalApproval || provider.invalid ||
              (provider.capabilities && !provider.capabilities.includes('chat')) ||
              (state.settings.modelPolicy === 'free-only' && !provider.local) ||
              (providerRequiresKey(provider.baseUrl) && !provider.credentialRef && !provider.secret?.trim())) {
            failure(400, 'The selected model is unavailable. Choose an available model.');
          }
          patch.codexPoolAccountId = '';
          patch.codexPoolWorkspaceRef = '';
          patch.modelReasoningEffort = '';
          if (agent.bindings) patch.bindings = { ...agent.bindings, cognition: { ...agent.bindings.cognition, model: patch.model } };
        }
        if (requestedEffort !== undefined) patch.modelReasoningEffort = await checkedProviderEffort(state, patch.model ?? agent.model, requestedEffort);
        if (patch.specialties !== undefined) patch.specialties = normalizeSpecialties(patch.specialties);
        if (patch.appearanceDescription !== undefined) patch.appearanceDescription = typeof patch.appearanceDescription === 'string' ? clean(patch.appearanceDescription).slice(0, 600) : '';
        if (patch.voiceProfile && typeof patch.voiceProfile === 'object') patch.voiceProfile = standaloneVoiceProfile(patch.voiceProfile, agent.voiceProfile);
        if (patch.externalEmail !== undefined) patch.externalEmail = cleanEmail(patch.externalEmail);
        Object.assign(agent, patch, { updatedAt: now() }); await save(state); return { agent };
      }
      if (method === 'DELETE') {
        if (state.memories.some(item => item.agentId === agent.id)) failure(409, 'This agent has saved memories. Export or remove them before removing its local profile.');
        if ((state.agentSkills || []).some(item => item.agentId === agent.id)) failure(409, 'This agent has saved skills. Retire or export them before removing its local profile.');
        const desktopFacts = await vault().readDesktopFacts?.(state) || [];
        if ([...(state.memoryFacts || []), ...desktopFacts].some(item => item.agentId === agent.id && item.status !== 'rejected')) failure(409, 'This agent has saved facts. Review its facts before removing the local profile.');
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
      const room = { id: id('room'), name: clean(body.name, 'New room'), description: clean(body.description), agentIds: [...new Set(agentIds)], messages: [], createdAt: now(), workMode: 'converse' };
      state.rooms.push(room);
      await save(state);
      return { room };
    }
    const chatModeMatch = pathname.match(/^\/api\/rooms\/([^/]+)\/(work-mode|approval-policy)$/);
    if (chatModeMatch && method === 'PATCH') {
      const modes = window.HexiGridChatWorkMode;
      const body = bodyOf(options);
      const field = chatModeMatch[2] === 'work-mode' ? 'workMode' : 'approvalPolicy';
      let value;
      await vault().writeProjection(current => {
        modes.initializeChatWorkModes(current);
        const room = current.rooms.find(item => item.id === chatModeMatch[1]);
        if (field === 'workMode') modes.setChatWorkMode(room, body?.mode, body?.expectedMode);
        else modes.setChatApprovalPolicy(room, body?.approvalPolicy, body?.expectedApprovalPolicy, current.settings.approvalPolicy);
        current.chatModeRevision = crypto.randomUUID();
        value = room[field];
        return current;
      });
      return { [field]: value };
    }
    const roomMatch = pathname.match(/^\/api\/rooms\/([^/]+)$/);
    if (roomMatch && method === 'PATCH') {
      let room = state.rooms.find(item => item.id === roomMatch[1]);
      if (!room) failure(404, 'Room not found.');
      const body = bodyOf(options);
      if (Object.hasOwn(body, 'memoryProjectId') && window.HexiGridAndroidOwnerMemory?.normalizeRoomProject) {
        if (room.archived || roomTurns.has(room.id) || room.messages.some(item => item.linkedTurn?.status === 'queued')) {
          failure(409, 'Finish the current reply before changing this chat’s Memory project.');
        }
        checkRoomProject(room, body);
        const projectId = await window.HexiGridAndroidOwnerMemory.normalizeRoomProject(body.memoryProjectId);
        const latest = requireUnlocked();
        const currentRoom = latest.rooms.find(item => item.id === room.id);
        if (!currentRoom || currentRoom.archived || roomTurns.has(room.id) || currentRoom.messages.some(item => item.linkedTurn?.status === 'queued') ||
            latest.localRestoreVersion !== state.localRestoreVersion ||
            (currentRoom.memoryProjectId || null) !== (room.memoryProjectId || null)) {
          failure(409, 'This chat’s Memory project changed.', { code: 'CHAT_MEMORY_PROJECT_CHANGED' });
        }
        currentRoom.memoryProjectId = projectId;
        state = latest;
        room = currentRoom;
      }
      if (body.archived !== undefined && typeof body.archived !== 'boolean') failure(400, 'Archived must be true or false.');
      if (body.archived !== undefined) room.archived = body.archived;
      if (body.name !== undefined) room.name = clean(body.name, room.name);
      if (body.description !== undefined) room.description = clean(body.description);
      if (Array.isArray(body.agentIds)) room.agentIds = body.agentIds.filter(agentId => state.agents.some(agent => agent.id === agentId));
      await save(state);
      return { room };
    }
    const organizeMessages = pathname.match(/^\/api\/rooms\/([^/]+)\/messages\/organize$/);
    if (organizeMessages && method === 'POST') {
      const source = state.rooms.find(item => item.id === organizeMessages[1]);
      if (!source) failure(404, 'Source room not found.');
      const body = bodyOf(options);
      const ids = body.messageIds;
      const mode = body.mode;
      if (!['fork', 'move', 'move-new'].includes(mode) || !Array.isArray(ids) || ids.length < 1 || ids.length > 100 || ids.some(value => typeof value !== 'string') || new Set(ids).size !== ids.length) failure(400, 'Choose an organization action and select between 1 and 100 unique messages.');
      const active = room => roomTurns.has(room.id) || ['ready', 'waiting', 'running'].includes(room.replyChain?.status);
      if (source.archived || active(source)) failure(409, source.archived ? 'Restore this room before organizing messages.' : 'Wait for this room’s active reply to finish before organizing messages.');
      const selected = source.messages.filter(message => ids.includes(message.id));
      if (selected.length !== ids.length) failure(409, 'Some selected messages changed. Refresh the room and select them again.');
      if (selected.some(message => !['user', 'agent'].includes(message.role) || message.linkedTurn?.status === 'queued')) failure(400, 'Only saved user and agent messages can be organized. Pending requests and system updates stay in their original room.');
      const organizedMessages = selected.map(message => ({
        id: mode === 'fork' ? id('msg') : message.id,
        ...(mode !== 'fork' ? { workspaceOriginRoomId: message.workspaceOriginRoomId || source.id } : {}),
        role: message.role, ...(message.agentId ? { agentId: message.agentId } : {}),
        ...(message.author ? { author: message.author } : {}), content: message.content,
        ...(message.transport ? { transport: message.transport } : {}),
        ...(Object.hasOwn(message, 'memoryProjectId') ? { memoryProjectId: message.memoryProjectId } : {}),
        ...(message.delivery ? { delivery: message.delivery } : {}), createdAt: message.createdAt,
      }));
      let destination;
      let createdRoom = null;
      if (mode !== 'move') {
        const name = clean(body.name, '').trim();
        if (!name) failure(400, 'Name the new conversation.');
        createdRoom = { id: id('room'), name, description: '', agentIds: [...source.agentIds], messages: organizedMessages, createdAt: now(),
          workMode: window.HexiGridChatWorkMode?.chatWorkMode(source) || 'converse' };
        if (source.memoryProjectId) createdRoom.memoryProjectId = source.memoryProjectId;
        state.rooms.push(createdRoom);
        destination = createdRoom;
      } else {
        destination = state.rooms.find(item => item.id === body.destinationRoomId);
        if (!destination || destination.id === source.id) failure(400, 'Choose a different destination room.');
        if (destination.archived || active(destination)) failure(409, destination.archived ? 'Restore the destination room first.' : 'Wait for the destination room’s active reply to finish.');
        destination.messages.push(...organizedMessages);
      }
      if (mode !== 'fork') {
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
      let room = state.rooms.find(item => item.id === userMessage[1]);
      if (!room) failure(404, 'Room not found.');
      if (room.archived) failure(409, 'Restore this room before sending.');
      if (room.syncedReplyProgress || room.replyChain?.status === 'transferred') {
        const { assertWorkspaceReplyCanStart } = await import('/workspace-reply-transfer.mjs');
        state = requireUnlocked();
        room = state.rooms.find(item => item.id === userMessage[1]);
        if (!room || room.archived) failure(409, 'This chat changed before sending.');
        assertWorkspaceReplyCanStart(room);
      }
      const body = bodyOf(options);
      checkRoomProject(room, body);
      const content = clean(body.content);
      if (!content) failure(400, 'Message is empty.');
      const selected = (Array.isArray(body.agentIds) ? body.agentIds : room.agentIds)
        .filter(agentId => state.agents.some(agent => agent.id === agentId));
      if (!selected.length) failure(400, 'Select at least one agent first.');
      room.agentIds = [...new Set([...room.agentIds, ...selected])];
      const message = { id: id('msg'), role: 'user', author: 'You', content, createdAt: now(), memoryProjectId: room.memoryProjectId || null };
      room.messages.push(message);
      await save(state);
      return { room, ownerMessageId: message.id };
    }
    const browserMessage = pathname.match(/^\/api\/rooms\/([^/]+)\/messages\/browser$/);
    if (browserMessage && method === 'POST') {
      const body = bodyOf(options);
      const content = clean(body.content).slice(0, 20000);
      const replyHash = body.replyId && window.HexiGridAndroidOwnerMemory?.captureProposal ? await hashText(content) : null;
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
        if (latestUserMessage && (latestUserMessage.memoryProjectId || null) !== (room.memoryProjectId || null)) {
          failure(409, 'The chat’s Memory project changed. Send the message again.', { code: 'BROWSER_TURN_CHANGED' });
        }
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
          const sameContent = existing.browserReplyContentHash
            ? existing.browserReplyContentHash === replyHash
            : (existing.browserReplyOriginalContent ?? existing.content) === text;
          if (existing.agentId !== agent.id || existing.role !== role || !sameContent) failure(409, 'That reply ID belongs to a different local reply.');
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
        const message = silent ? null : { id: id('msg'), role, agentId: agent.id, author: agent.name, content: text, transport: phoneApp ? 'android-app-bridge' : 'browser-webllm', delivery: replyError ? 'failed' : phoneApp ? 'phone-app' : 'local-only', createdAt: now(), ...safeTraceFields({ ...trace, elapsedMs: undefined }), ...(replyId ? { browserReplyId: replyId } : {}) };
        if (message) {
          window.HexiGridAndroidOwnerMemory?.captureProposal?.(current, room, agent, message, body.startedWorkMode);
          const proposalChangedReply = message.content !== text;
          window.HexiGridChatWorkMode?.applyAgentChatModeReply(room, message, body.startedWorkMode);
          if (replyHash && proposalChangedReply) {
            message.browserReplyContentHash = replyHash;
            delete message.browserReplyOriginalContent;
          }
          room.messages.push(message);
        }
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
    const messages = pathname.match(/^\/api\/rooms\/([^/]+)\/(messages|resume|reply-transfer)$/);
    if (messages && method === 'POST') {
      const roomId = messages[1];
      let room = state.rooms.find((item) => item.id === roomId); if (!room) failure(404, 'Room not found.'); if (room.archived) failure(409, 'Restore this room before sending.'); const body = bodyOf(options);
      checkRoomProject(room, body);
      if (roomTurns.has(room.id)) failure(409, 'This room is already replying. Stop it or wait.');
      const resuming = messages[2] === 'resume';
      const moving = messages[2] === 'reply-transfer';
      let incoming, incomingOffer;
      const transferOwner = googleWorkspaceOwner;
      const transferGeneration = authGeneration;
      const authorizeTransfer = current => {
        if (!transferOwner || googleWorkspaceOwner !== transferOwner || authGeneration !== transferGeneration ||
            !googleWorkspaceRestoreAvailable(current) || current.workspaceAgentProfileSync?.subject !== transferOwner) {
          failure(403, 'Enable encrypted workspace sync on this device before moving replies.');
        }
      };
      const checkTransferredModel = (current, agentId, model) => {
        const agent = current.agents.find(item => item.id === agentId);
        const route = routeForModel(current, model);
        if (agent?.model !== model || !['browser', 'local-opencode'].includes(agent.transport) || route?.provider.kind !== 'browser-cloud' ||
            route.provider.local || route.provider.enabled === false || route.provider.requiresLocalApproval || !route.provider.baseUrl?.startsWith('https://') ||
            !route.provider.modelIds?.includes(route.model) || (usesAccountSignIn(route.provider.apiStyle) && !route.provider.credentialRef)) {
          failure(409, 'Connect the same provider account and model for each remaining agent on this device.');
        }
      };
      if (moving) {
        authorizeTransfer(state);
        const transfer = await import('/workspace-reply-transfer.mjs');
        state = requireUnlocked();
        authorizeTransfer(state);
        room = state.rooms.find(item => item.id === roomId);
        if (!room || room.archived || roomTurns.has(roomId)) failure(409, 'The chat is unavailable or already replying on this device.');
        if (body.action === 'request') {
          const transferId = crypto.randomUUID(), requestedAt = now();
          await vault().writeProjection(current => {
            authorizeTransfer(current);
            room = current.rooms.find(item => item.id === roomId);
            if (!room || roomTurns.has(roomId)) failure(409, 'The chat is unavailable or already replying on this device.');
            transfer.queueReplyTransfer(room, body, transferId, requestedAt);
            return current;
          }, authorizeTransfer);
          return { room, requested: true };
        }
        if (body.action !== 'continue') failure(400, 'Choose whether to move or continue the reply.');
        incomingOffer = transfer.readyReplyTransfer(room, body.transferId);
        if (!incomingOffer) failure(409, 'No saved reply is ready for this device.');
        for (const step of incomingOffer.discussion?.participants || incomingOffer.steps) checkTransferredModel(state, step.agentId, step.model);
        incoming = transfer.transferredReplyChain(incomingOffer);
        body.includeUserMessage = false;
        body.requestId = incoming.requestId;
      }
      const previous = room.replyChain;
      const parent = room.messages.findLast(item => item.role === 'user');
      if (resuming) {
        if (previous?.runner !== 'standalone-cloud' || previous.status !== 'interrupted' || previous.requestId !== body.requestId ||
            previous.ownerMessageId !== parent?.id || previous.memoryProjectId !== (room.memoryProjectId || null) ||
            !Array.isArray(previous.agentIds) || !Number.isSafeInteger(previous.index) || previous.index < 0 || previous.index > previous.agentIds.length) {
          failure(409, 'This saved reply can no longer be resumed in the current chat.');
        }
        if (googleWorkspaceOwner && state.workspaceAgentProfileSync?.subject === googleWorkspaceOwner &&
            room.syncedReplyStop?.requestId === previous.requestId && previous.controlId && room.syncedReplyStop.controlId === previous.controlId) {
          if (stopStandaloneReply(state, room, previous.requestId, previous.controlId)) await save(state);
          failure(409, 'This reply was stopped from another device.');
        }
        if (!['continue', 'retry'].includes(body.choice)) failure(400, 'Choose whether to continue or retry the uncertain agent.');
        const uncertain = previous.interruptedAgentId;
        if ((uncertain && previous.agentIds[previous.index] !== uncertain) || (body.choice === 'retry' && !uncertain)) {
          failure(409, 'There is no matching uncertain agent to retry.');
        }
        body.includeUserMessage = false;
        body.parentMessageId = parent.id;
      } else if (body.checkpoint === true && previous?.runner === 'standalone-cloud' && previous.requestId === body.requestId) {
        return { room, requestId: previous.requestId, duplicate: true };
      }
      if (!moving && (room.syncedReplyProgress || previous?.status === 'transferred')) {
        const { assertWorkspaceReplyCanStart } = await import('/workspace-reply-transfer.mjs');
        assertWorkspaceReplyCanStart(requireUnlocked().rooms.find(item => item.id === room.id));
      }
      if (body.includeUserMessage === false && body.parentMessageId != null &&
          body.parentMessageId !== parent?.id) {
        failure(409, 'The chat changed before this reply started.');
      }
      const selected = [...new Set(Array.isArray(body.agentIds) ? body.agentIds : room.agentIds)].map(agentId => state.agents.find(agent => agent.id === agentId)).filter(Boolean);
      if (!moving && !resuming && !selected.length) failure(400, 'Select at least one agent first.');
      const checkpoint = moving || resuming || (body.checkpoint === true && !body.imageDataUrl && selected.every(agent => routeForModel(state, agent.model)?.provider.kind === 'browser-cloud'));
      const turn = { requestId: clean(body.requestId, id('turn')), controller: new AbortController() };
      roomTurns.set(room.id, turn);
      const signal = options.signal ? AbortSignal.any([options.signal, turn.controller.signal]) : turn.controller.signal;
      try {
        if (body.includeUserMessage !== false) { const content = clean(body.content); if (!content) failure(400, 'Message is empty.'); room.messages.push({ id: id('msg'), role: 'user', author: 'You', content, createdAt: now(), memoryProjectId: room.memoryProjectId || null }); await save(state); }
        const latestUserMessage = [...room.messages].reverse().find(item => item.role === 'user');
        const continuation = incoming || (resuming ? previous : null);
        const steps = continuation?.agentIds || selected.map(agent => agent.id);
        const assignedModels = continuation?.assignedModels || Object.fromEntries(selected.map(agent => [agent.id, agent.model]));
        const firstStep = resuming ? previous.index + (body.choice === 'continue' && previous.interruptedAgentId ? 1 : 0) : 0;
        const startedAt = continuation?.createdAt || now();
        const controlId = incoming?.controlId || (checkpoint ? crypto.randomUUID() : null);
        const controlVersion = incoming?.controlVersion || (resuming ? (previous.controlVersion || 0) + 1 : 1);
        const discussing = continuation ? continuation.discussion : checkpoint && steps.length > 1;
        const discussion = discussing ? await import('/room-discussion.mjs') : null;
        const discussionParticipants = continuation?.discussionParticipants || (discussion ? [...steps] : undefined);
        const responseOutcomes = continuation?.responseOutcomes || {};
        let discussionRound = continuation?.discussionRound || 1;
        let followUpRequested = continuation?.followUpRequested;
        const canTransfer = checkpoint && Boolean(transferOwner && state.workspaceAgentProfileSync?.subject === transferOwner &&
          (discussionParticipants || steps).every(agentId => {
            const route = routeForModel(state, assignedModels[agentId]);
            return route?.provider.kind === 'browser-cloud' && !route.provider.local && route.provider.baseUrl?.startsWith('https://');
          }));
        const transferSupport = canTransfer ? await import('/workspace-reply-transfer.mjs') : null;
        const setCheckpoint = (target, index, status, agentId) => {
          target.replyChain = { runner: 'standalone-cloud', requestId: turn.requestId, controlId, controlVersion, ownerMessageId: latestUserMessage.id,
            memoryProjectId: room.memoryProjectId || null, agentIds: steps, assignedModels, index, status, createdAt: startedAt,
            ...(incoming || continuation?.transferred ? { transferred: true } : {}),
            ...(discussion ? { discussion: true, discussionParticipants, discussionRound, followUpRequested, responseOutcomes } : {}),
            ...(agentId ? { currentAgentId: agentId } : {}), ...(canTransfer ? { canTransfer: true } : {}) };
        };
        const publishCheckpoint = () => {
          if (typeof window.CustomEvent === 'function') window.dispatchEvent(new window.CustomEvent('hexigrid:room-updated', { detail: { roomId: room.id } }));
        };
        const turnGeneration = stateSessions.get(state);
        const restoreVersion = state.localRestoreVersion;
        const memoryProject = room.memoryProjectId || null;
        const updateTurn = async (update, starting = false) => {
          let saved;
          await vault().writeProjection(current => {
            const target = current.rooms.find(item => item.id === roomId);
            if (!target || target.archived || (target.memoryProjectId || null) !== memoryProject ||
                target.messages.findLast(item => item.role === 'user')?.id !== latestUserMessage?.id) {
              failure(409, 'The chat changed during this saved reply.');
            }
            if (checkpoint && !starting && (target.replyChain?.requestId !== turn.requestId || target.replyChain.controlId !== controlId)) {
              failure(409, 'Another device changed control of this reply.');
            }
            const sameResumableAttempt = resuming && ['ready', 'running', 'interrupted'].includes(target.replyChain?.status) &&
              target.replyChain?.index === previous?.index;
            if (checkpoint && starting && !incoming && (target.replyChain?.requestId !== previous?.requestId ||
                target.replyChain?.controlId !== previous?.controlId || (target.replyChain?.status !== previous?.status && !sameResumableAttempt))) {
              failure(409, 'The saved reply changed before it could start.');
            }
            update(current, target);
            saved = target;
            return current;
          }, current => {
            signal.throwIfAborted();
            if (authGeneration !== turnGeneration || current.localRestoreVersion !== restoreVersion) failure(409, 'The workspace changed during this reply.');
            if (incoming || continuation?.transferred) authorizeTransfer(current);
          }, undefined, { queueIfBusy: true });
          room = saved;
          publishCheckpoint();
        };
        if (checkpoint) {
          if (!latestUserMessage) failure(409, 'Save the owner message before starting its reply.');
          await updateTurn((current, currentRoom) => {
            if (incoming) {
              const offer = transferSupport?.readyReplyTransfer(currentRoom, body.transferId);
              if (!offer || JSON.stringify(offer) !== JSON.stringify(incomingOffer)) failure(409, 'The saved reply changed before it could move.');
              for (const step of offer.discussion?.participants || offer.steps) checkTransferredModel(current, step.agentId, step.model);
            }
            setCheckpoint(currentRoom, firstStep, firstStep === steps.length ? 'completed' : 'ready');
          }, true);
        }
        const trace = { roomId: room.id, turnRequestId: turn.requestId, parentMessageId: latestUserMessage?.id || null };
        for (let index = firstStep; index < steps.length; index++) {
          signal.throwIfAborted();
          state = requireUnlocked();
          let currentRoom = state.rooms.find(item => item.id === room.id);
          let currentAgent = state.agents.find(item => item.id === steps[index]);
          if (!currentRoom || currentRoom.archived) failure(409, 'This chat is no longer available for the saved reply.');
          if (checkpoint && (currentRoom.replyChain?.requestId !== turn.requestId || currentRoom.messages.findLast(item => item.role === 'user')?.id !== latestUserMessage.id ||
              (currentRoom.memoryProjectId || null) !== (room.memoryProjectId || null))) failure(409, 'The chat changed during this saved reply.');
          if (transferSupport && googleWorkspaceOwner === transferOwner && state.workspaceAgentProfileSync?.subject === transferOwner &&
              currentRoom.syncedReplyTransferRequest && currentRoom.replyChain?.controlId === controlId) {
            let transferred = false;
            await updateTurn((latest, target) => {
              if (googleWorkspaceOwner === transferOwner && latest.workspaceAgentProfileSync?.subject === transferOwner) {
                transferred = Boolean(transferSupport.releaseReplyTransfer(target, now()));
              }
            });
            if (transferred) return { room, transferred: true };
          }
          checkUsageBudget(state);
          if (!currentAgent || !currentRoom.agentIds.includes(currentAgent.id)) {
            if (checkpoint) await updateTurn((_, target) => setCheckpoint(target, index + 1, index + 1 === steps.length ? 'completed' : 'ready'));
            continue;
          }
          if (checkpoint) {
            await updateTurn((latest, target) => {
              const candidate = latest.agents.find(item => item.id === steps[index]);
              if (!candidate || !target.agentIds.includes(candidate.id)) {
                setCheckpoint(target, index + 1, index + 1 === steps.length ? 'completed' : 'ready');
                return;
              }
              if (assignedModels?.[candidate.id] !== candidate.model) failure(409, 'An agent changed models. Send a new message to use the new assignment.');
              if (incoming || continuation?.transferred) checkTransferredModel(latest, candidate.id, candidate.model);
              checkUsageBudget(latest);
              setCheckpoint(target, index, 'running', candidate.id);
            });
            if (room.replyChain.currentAgentId !== steps[index]) continue;
            state = requireUnlocked();
            currentRoom = state.rooms.find(item => item.id === roomId);
            currentAgent = state.agents.find(item => item.id === steps[index]);
            if (!currentRoom || currentRoom.archived) failure(409, 'This chat is no longer available for the saved reply.');
            if (!currentAgent || currentAgent.model !== assignedModels[steps[index]]) failure(409, 'An agent changed models. Send a new message to use the new assignment.');
          }
          const responderStartedAt = Date.now();
          const startedWorkMode = window.HexiGridChatWorkMode?.chatWorkMode(currentRoom);
          let result, replyError, parsed, content, silent;
          try {
            const dispatchGuard = checkpoint ? latest => {
              if (incoming || continuation?.transferred) authorizeTransfer(latest);
              const nextRoom = latest.rooms.find(item => item.id === roomId);
              if (!nextRoom || nextRoom.archived || nextRoom.replyChain?.controlId !== controlId || nextRoom.replyChain.currentAgentId !== currentAgent.id ||
                  !nextRoom.agentIds.includes(currentAgent.id) || nextRoom.messages.findLast(item => item.role === 'user')?.id !== latestUserMessage.id ||
                  (nextRoom.memoryProjectId || null) !== (room.memoryProjectId || null)) failure(409, 'The chat changed before this saved reply could continue.');
              if (incoming || continuation?.transferred) checkTransferredModel(latest, currentAgent.id, assignedModels[currentAgent.id]);
              else if (latest.agents.find(item => item.id === currentAgent.id)?.model !== assignedModels[currentAgent.id]) {
                failure(409, 'An agent changed models before dispatch. Send a new message to use the new assignment.');
              }
            } : undefined;
            result = await completeAgent(state, currentAgent, currentRoom, clean(body.imageDataUrl), signal, trace, discussion?.ROOM_DISCUSSION_GUIDANCE, dispatchGuard);
            parsed = discussion?.parseRoomDiscussionDecision(result.content);
            content = parsed?.text ?? result.content;
            silent = parsed?.decision === 'NO_REPLY' || currentRoom.agentIds.length > 1 && String(result.content || '').trim() === '[NO_REPLY]';
            if (parsed?.decision && !silent && !content) throw new Error('The discussion responder returned an empty reply.');
          } catch (error) {
            if (signal.aborted) throw error;
            replyError = error;
          }
          await updateTurn((state, latestRoom) => {
            if (!latestRoom.agentIds.includes(currentAgent.id)) {
              if (checkpoint) setCheckpoint(latestRoom, index + 1, index + 1 === steps.length ? 'completed' : 'ready');
              return;
            }
            if (!replyError) {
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
              if (!silent) {
                const previousReply = latestRoom.messages.findLast(item => item.role === 'agent' && item.agentId === currentAgent.id && item.turnRequestId === turn.requestId);
                if (parsed?.decision === 'INPUT') { steps.length = index + 1; followUpRequested = false; }
                if (parsed?.decision === 'CONTINUE' && discussion.normalizeRoomDiscussionText(content) !== discussion.normalizeRoomDiscussionText(previousReply?.content)) followUpRequested = true;
                const message = { id: id('msg'), role: 'agent', agentId: currentAgent.id, author: currentAgent.name, content,
                  transport: phoneApp ? 'android-app-bridge' : 'direct-browser', delivery: phoneApp ? 'phone-app' : 'direct-browser', source: usageSource,
                  createdAt: now(), ...safeTraceFields(trace), ...(usageId ? { usageId } : {}) };
                window.HexiGridAndroidOwnerMemory?.captureProposal?.(state, latestRoom, currentAgent, message, startedWorkMode);
                window.HexiGridChatWorkMode?.applyAgentChatModeReply(latestRoom, message, startedWorkMode);
                latestRoom.messages.push(message);
              }
              addReceipt(state, { agentId: currentAgent.id, action: `${phoneApp ? 'phone-app' : 'model'}:${currentAgent.model}`, capability: 'conversation', source: usageSource,
                detail: `${currentAgent.name} ${silent ? 'chose not to reply' : 'replied'} through ${phoneApp ? 'the connected phone app' : 'a direct browser HTTPS request'}.`,
                ...safeTraceFields({ ...trace, elapsedMs: result.elapsedMs ?? Date.now() - responderStartedAt }) });
            } else {
              responseOutcomes[currentAgent.id] = 'failed';
              const code = replyError?.code || replyError?.body?.code || '';
              const detail = (['LOCAL_TOKEN_BUDGET_EXHAUSTED', 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED', 'PROVIDER_INPUT_CONTEXT_LIMIT', 'PROVIDER_MODEL_NO_QUOTA', 'PROVIDER_RATE_LIMITED', providerModelUnavailableCode].includes(code) ||
                  code.startsWith('subscription_sharing_') || code.startsWith('chatpass_v2_') || code === 'CHATGPT_PLAN_RESPONSE_FAILED')
                ? String(replyError.message || '').slice(0, 500)
                : `${currentAgent.name} could not reply. Check their model connection and try again.`;
              latestRoom.messages.push({ id: id('msg'), role: 'system', agentId: currentAgent.id, author: currentAgent.name, content: detail, delivery: 'failed', createdAt: now(), ...safeTraceFields({ ...trace, elapsedMs: Date.now() - responderStartedAt }) });
              addReceipt(state, { agentId: currentAgent.id, action: `model:${currentAgent.model}`, capability: 'conversation', risk: 'medium', status: 'failed', detail: `${currentAgent.name} could not complete the room reply.`, source: 'direct-browser', ...safeTraceFields({ ...trace, elapsedMs: Date.now() - responderStartedAt }) });
            }
            if (discussion && index + 1 === steps.length && followUpRequested) {
              const peers = discussionParticipants.filter(agentId => latestRoom.agentIds.includes(agentId) && responseOutcomes[agentId] !== 'failed');
              if (peers.length > 1 && discussionRound < discussion.MAX_ROOM_DISCUSSION_ROUNDS) {
                discussionRound++;
                steps.push(...peers);
              } else if (peers.length > 1) {
                latestRoom.messages.push({ id: id('msg'), role: 'system', author: 'System', content: `The team paused after ${discussion.MAX_ROOM_DISCUSSION_ROUNDS} discussion rounds.`, createdAt: now(), ...safeTraceFields(trace) });
              }
              followUpRequested = false;
            }
            if (checkpoint) setCheckpoint(latestRoom, index + 1, index + 1 === steps.length ? 'completed' : 'ready');
          });
        }
        signal.throwIfAborted();
        return { room };
      } catch (error) {
        if (turn.controller.signal.reason !== 'owner-stop') throw error;
        return { stopped: true, room: requireUnlocked().rooms.find(item => item.id === room.id) || room };
      } finally { if (roomTurns.get(room.id) === turn) roomTurns.delete(room.id); }
    }
    const folderApproval = pathname.match(/^\/api\/rooms\/([^/]+)\/approvals\/([^/]+)$/);
    if (folderApproval && method === 'POST') {
      const body = bodyOf(options);
      if (body.onOtherDevice !== true) failure(404, 'Review the original folder request on its host.');
      const subject = googleWorkspaceOwner;
      const generation = authGeneration;
      const { queueFolderDecision } = await import('/workspace-folder-review.mjs');
      const authorize = current => {
        if (!subject || googleWorkspaceOwner !== subject || authGeneration !== generation ||
            !googleWorkspaceRestoreAvailable(current) || current.workspaceAgentProfileSync?.subject !== subject) {
          failure(403, 'Open the signed-in workspace with sync enabled to review on another device.');
        }
      };
      const [, roomId, approvalId] = folderApproval;
      const requestedAt = now();
      let room;
      let saved;
      await vault().writeProjection(current => {
        authorize(current);
        room = queueFolderDecision(current, roomId, approvalId, body.reviewId, body.decision, requestedAt);
        saved = current;
        return current;
      }, authorize);
      return { requested: true, room: (await publicRooms(saved, [room]))[0] };
    }
    const stopRoom = pathname.match(/^\/api\/rooms\/([^/]+)\/stop$/);
    if (stopRoom && method === 'POST') {
      const room = state.rooms.find(item => item.id === stopRoom[1]);
      if (!room) failure(404, 'Room not found.');
      const body = bodyOf(options);
      if (typeof body.requestId !== 'string' || !body.requestId.trim()) failure(400, 'Specify the reply requestId to stop.');
      if (body.onOtherDevice === true) {
        if (!googleWorkspaceRestoreAvailable(state) || state.workspaceAgentProfileSync?.subject !== googleWorkspaceOwner) {
          failure(403, 'Open the signed-in workspace with sync enabled to stop a reply on another device.');
        }
        const { queueWorkspaceReplyStop } = await import('/google-workspace-backup.mjs');
        const current = requireUnlocked();
        if (!googleWorkspaceRestoreAvailable(current) || current.workspaceAgentProfileSync?.subject !== googleWorkspaceOwner ||
            stateSessions.get(state) !== stateSessions.get(current)) failure(403, 'The workspace changed before stopping the reply.');
        const target = current.rooms.find(item => item.id === room.id);
        queueWorkspaceReplyStop(target, body.requestId, body.controlId, now());
        await save(current);
        return { requested: true, room: target };
      }
      const stopped = stopStandaloneReply(state, room, body.requestId);
      if (stopped) await save(state);
      return { stopped, roomId: stopRoom[1] };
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

    if (pathname === '/api/live/custom-voice' && method === 'POST') {
      const { createCustomVoice, customVoiceAccess } = await import('/custom-voice-provider.mjs');
      const body = bodyOf(options);
      const agent = state.agents.find(item => item.id === body?.agentId);
      const provider = state.providers.find(item => item.id === body?.providerId);
      if (!agent) failure(404, 'Choose an agent before creating a voice.');
      if (!provider?.enabled || !provider.capabilities?.includes('speech')) failure(400, 'Choose a connected speech provider first.');
      const authorize = () => {
        const current = requireUnlocked();
        if (current.settings.tokenBudget7d != null) failure(422, 'Custom voice generation cannot be bounded by the configured 7-day token limit.', { code: 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED' });
        const access = customVoiceAccess(body.approved);
        if (access) failure(access.status, access.error, access);
        const speech = current.providers.find(item => item.id === provider.id);
        if (!speech?.enabled || !speech.capabilities?.includes('speech') || speech.baseUrl !== provider.baseUrl || speech.apiStyle !== provider.apiStyle ||
            speech.credentialRef !== provider.credentialRef || speech.secret !== provider.secret || !current.agents.some(item => item.id === agent.id)) {
          failure(409, 'The agent or provider changed. Review and approve the voice again.');
        }
      };
      authorize();
      const record = async status => {
        await vault().writeProjection(current => {
          addReceipt(current, { agentId: agent.id, action: 'custom_voice_create', capability: 'generate_media', risk: 'high', status, source: 'provider',
            detail: status === 'completed' ? 'The provider created a consented custom voice. HexiGrid did not store the recordings.' : 'The provider could not complete custom voice creation.' });
          return current;
        });
      };
      let voice;
      try {
        voice = await createCustomVoice({ ...provider, baseUrl: providerApi().cleanUrl(provider.baseUrl) }, await providerSecret(provider), body, {
          authorize, signal: options.signal, fetcher: window.HexiGridAndroidProviderHttp?.fetch || fetch,
        });
      } catch (error) {
        await record('failed').catch(() => {});
        failure(error.status || 502, error.message);
      }
      await record('completed');
      return { voice };
    }

    if (pathname === '/api/live/speech' && method === 'POST') {
      if (state.settings.tokenBudget7d != null) failure(422, 'Speech generation cannot be bounded by the configured 7-day token limit. Clear the local token limit to use it.', { code: 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED' });
      const body = bodyOf(options); const provider = state.providers.find((item) => item.id === clean(body.providerId));
      if (!provider?.enabled || !provider.capabilities?.includes('speech')) failure(400, 'Choose a provider configured for speech generation.');
      if (!provider.modelIds.includes(clean(body.model))) failure(400, 'Choose one of this provider’s configured speech models.');
      const { evaluatePolicy } = await import('/policy.mjs');
      const settings = requireUnlocked().settings;
      const policy = evaluatePolicy({ ...settings, ownerAction: true, capability: 'generate_media', risk: provider.local ? 'low' : 'medium' });
      if (policy.decision === 'deny') failure(403, policy.reason, { denied: true, policy });
      if (policy.decision === 'ask' && body.approved !== true) failure(409, policy.reason, { approvalRequired: true, policy });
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
      state.liveTranscripts = [transcript, ...(state.liveTranscripts || [])]; addReceipt(state, { action: `live-transcript:${transcript.id}:save`, capability: 'write_local', detail: 'A live transcript was saved to this browser.' }); await save(state); return { transcript };
    }
    const liveTranscript = pathname.match(/^\/api\/live\/transcripts\/([a-z0-9-]+)$/);
    if (liveTranscript && method === 'DELETE') {
      const before = state.liveTranscripts?.length || 0;
      state.liveTranscripts = (state.liveTranscripts || []).filter(item => item.id !== liveTranscript[1]);
      if (state.liveTranscripts.length === before) failure(404, 'Transcript not found.');
      (state.deletedLiveTranscripts ??= []).push({ id: liveTranscript[1] });
      await save(state);
      return { ok: true };
    }

    if (pathname === '/api/workspace-sync/media' && method === 'POST') {
      const subject = googleWorkspaceOwner;
      if (!googleWorkspaceRestoreAvailable(state) || options.headers?.['x-hexigrid-agent-sync-subject'] !== subject) failure(403, 'Open your signed-in workspace to sync media.');
      const { projectWorkspaceMedia, checkWorkspaceMediaChange } = await import('/workspace-media.mjs');
      const { key, record } = bodyOf(options);
      state = requireUnlocked();
      if (googleWorkspaceOwner !== subject || !googleWorkspaceRestoreAvailable(state)) failure(403, 'The Google account changed.');
      checkWorkspaceMediaChange(projectWorkspaceMedia(state), key, record);
      const item = state.media.find(row => row.id === record.id);
      return { data: state.privateFiles.files.find(file => file.area === 'media' && file.path === item.filename).data };
    }
    if (pathname === '/api/workspace-sync/records' && ['GET', 'PUT'].includes(method)) {
      if (!googleWorkspaceRestoreAvailable(state)) failure(403, 'Open your signed-in Google workspace first.');
      const subject = googleWorkspaceOwner;
      const { applyGoogleWorkspaceRecordChanges, datedMemoryRecordKey, projectGoogleWorkspaceBackupRecords, validGoogleWorkspaceFileId } = await import('/google-workspace-backup.mjs');
      const revision = current => current.googleWorkspaceRecords?.subject === subject ? current.googleWorkspaceRecords.fileId : null;
      function authorize(current) {
        if (googleWorkspaceOwner !== subject || !googleWorkspaceRestoreAvailable(current)) failure(403, 'The Google account or workspace changed.');
      }
      function assertMemoryRevision(current) {
        authorize(current);
        if (current.localRestoreVersion !== state.localRestoreVersion || current.ownerMemoryVersion !== state.ownerMemoryVersion) {
          failure(409, 'The dated memories changed during sync. Your local edits were kept.');
        }
      }
      authorize(requireUnlocked());
      if (method === 'GET') {
        if (state.memoryFacts?.length) {
          const { prepareLocalFactsForDatedBackup } = await import('/local-memory-facts.mjs');
          const converted = await prepareLocalFactsForDatedBackup(state.privateFiles, state.memoryFacts);
          await vault().writeProjection(current => {
            const files = (current.privateFiles?.files || []).filter(file => file.area !== 'dated-memory');
            const areas = [...new Set([...(current.privateFiles?.areas || []), 'dated-memory'])];
            return { ...current, privateFiles: { ...current.privateFiles, areas,
              files: [...files, ...converted.files.filter(file => file.area === 'dated-memory')] }, memoryFacts: [], ownerMemoryVersion: crypto.randomUUID() };
          }, assertMemoryRevision);
        }
        const current = requireUnlocked();
        const records = await projectGoogleWorkspaceBackupRecords(current);
        authorize(requireUnlocked());
        return { records, datedMemoryLineages: [...new Set(current.agents.map(agent => agent.continuityLineage?.id).filter(Boolean))],
          fileId: revision(current), mediaReady: current.googleWorkspaceRecords?.mediaReady === true, documentsReady: current.googleWorkspaceRecords?.documentsReady === true };
      }
      const { changes, expectedFileId, fileId, mediaData } = bodyOf(options);
      const notes = new Map();
      if (!Array.isArray(changes) || changes.length > 50_000 || !validGoogleWorkspaceFileId(fileId)) failure(400, 'Invalid synced workspace records.');
      const { mediaRecordKey, prepareWorkspaceMedia, updateVaultMedia } = await import('/workspace-media.mjs');
      const prepared = await prepareWorkspaceMedia(changes, mediaData);
      const historyChanges = changes.filter(change => datedMemoryRecordKey(change?.key));
      const datedMemoryFiles = [];
      if (historyChanges.length) {
        const { datedMemoryBackupFile, datedMemoryBackupHistory, planDatedMemoryHistoryAppend } = await import('/dated-memory-history.mjs');
        const files = state.privateFiles?.files || [];
        for (const { key, before, after } of historyChanges) {
          const lineageId = key.slice('dated-memory:'.length);
          if ((before !== null && !Array.isArray(before)) || !Array.isArray(after)) failure(400, 'Invalid dated memory history.');
          if (!state.agents.some(agent => agent.continuityLineage?.id === lineageId)) failure(409, 'The synced dated memory belongs to another agent lineage.');
          const current = await datedMemoryBackupHistory(files, lineageId);
          const logs = await planDatedMemoryHistoryAppend(lineageId, current, after, before);
          for (const log of logs) datedMemoryFiles.push(await datedMemoryBackupFile(log));
        }
      }
      for (const change of changes) {
        if (change?.key?.startsWith?.('note:') && change.after) {
          notes.set(change.after.id, await window.HexiGridAndroidOwnerMemory?.normalizeSyncedNote?.(change.after));
        }
      }
      await vault().writeProjection(current => {
        if (revision(current) !== expectedFileId) failure(409, 'The workspace record revision changed. Your local edits were kept.');
        const next = applyGoogleWorkspaceRecordChanges({ ...current, workspaceDocuments: current.workspaceDocuments || [] },
          changes.filter(change => !mediaRecordKey(change.key) && !datedMemoryRecordKey(change.key)), {
          busyChat: (id, kind) => roomTurns.has(id) || (kind === 'scope' &&
            current.rooms.find(room => room.id === id)?.messages.some(message => message.linkedTurn?.status === 'queued')),
          validateNote: note => notes.get(note.id),
        });
        // A chat or note save based on the previous snapshot must re-read these records.
        if (changes.some(change => !/^reply-(?:progress|stop):/.test(change.key))) next.ownerMemoryVersion = crypto.randomUUID();
        updateVaultMedia(next, changes, prepared);
        if (datedMemoryFiles.length) {
          const bundle = next.privateFiles || { files: [], areas: [] };
          const paths = new Set(datedMemoryFiles.map(file => file.path));
          next.privateFiles = { ...bundle, areas: [...new Set([...(bundle.areas || []), 'dated-memory'])],
            files: [...bundle.files.filter(file => file.area !== 'dated-memory' || !paths.has(file.path)), ...datedMemoryFiles] };
        }
        next.googleWorkspaceRecords = { subject, fileId, documentsReady: true, mediaReady: true };
        return next;
      }, current => {
        authorize(current);
        if (historyChanges.length) {
          assertMemoryRevision(current);
          if (historyChanges.some(({ key }) => !current.agents.some(agent => agent.continuityLineage?.id === key.slice('dated-memory:'.length)))) {
            failure(409, 'A synced dated memory belongs to a different agent lineage.');
          }
        }
      });
      const current = requireUnlocked();
      authorize(current);
      let stopped = false;
      if (current.workspaceAgentProfileSync?.subject === subject) {
        for (const room of current.rooms) {
          const stop = room.syncedReplyStop;
          if (stop) stopped = stopStandaloneReply(current, room, stop.requestId, stop.controlId) || stopped;
        }
      }
      if (stopped) await save(current);
      return { fileId };
    }
    if (pathname === '/api/workspace-sync' && ['GET', 'PUT'].includes(method)) {
      if (!googleWorkspaceRestoreAvailable(state)) failure(403, 'Open your signed-in Google workspace first.');
      const subject = googleWorkspaceOwner;
      const checkpoint = current => current.googleWorkspaceSync?.subject === subject ? current.googleWorkspaceSync : null;
      const { googleWorkspaceCheckpoint, googleWorkspaceFingerprint } = await import('/google-workspace-backup.mjs');
      if (method === 'GET') {
        const fingerprint = await googleWorkspaceFingerprint(state);
        if (googleWorkspaceOwner !== subject || !googleWorkspaceRestoreAvailable(requireUnlocked())) failure(401, 'The Google account changed.');
        return { checkpoint: checkpoint(state), fingerprint };
      }
      const body = bodyOf(options);
      const next = googleWorkspaceCheckpoint(subject, body.fileId, body.fingerprint);
      await vault().writeProjection(current => ({ ...current, googleWorkspaceSync: next }), current => {
        if (googleWorkspaceOwner !== subject || !googleWorkspaceRestoreAvailable(current) ||
            (checkpoint(current)?.fileId ?? null) !== body.expectedFileId) {
          failure(409, 'The local workspace revision changed. Your edits were kept.');
        }
      });
      return { checkpoint: next };
    }
    if (pathname === '/api/backup/export' && method === 'POST') {
      const body = bodyOf(options);
      const passphrase = String(body.passphrase || '');
      // The vault request already detached this state. Copy only the settings
      // we redact so a large media file is not cloned again before encryption.
      const backup = { ...state, settings: { ...state.settings } };
      delete backup.localRestoreVersion;
      delete backup.agentProfileSync;
      delete backup.workspaceAgentProfileSync;
      delete backup.googleWorkspaceSync;
      delete backup.googleWorkspaceRecords;
      backup.providers = backup.providers.map(({ secret, credentialRef, ...provider }) => ({ ...provider, secret: '' }));
      if (body.googleWorkspace === true) {
        if (!googleWorkspaceOwner || window.HexiGridGoogle?.current()?.uid !== googleWorkspaceOwner ||
            body.approved !== true) failure(403, 'Approve workspace backup from your signed-in Google workspace.');
        if (passphrase.length < 12 || passphrase.length > 400) failure(400, 'Use a workspace password of 12 to 400 characters.');
        const subject = googleWorkspaceOwner;
        const { googleWorkspaceFingerprint } = await import('/google-workspace-backup.mjs');
        const fingerprint = await googleWorkspaceFingerprint(state);
        backup.settings.auth = { googleSubject: googleWorkspaceOwner };
        backup.settings.sync = initialState().settings.sync;
        if (typeof body.theme === 'string' && /^[a-z-]{1,40}$/.test(body.theme)) backup.settings.workspaceTheme = body.theme;
        delete backup.backup;
        const envelope = await window.HexiGridBrowserCrypto.encryptWithPassphrase(backup, passphrase, 'google-workspace');
        if (googleWorkspaceOwner !== subject || !googleWorkspaceRestoreAvailable(requireUnlocked())) failure(401, 'The Google account changed.');
        return { envelope, fingerprint };
      }
      const envelope = await window.HexiGridBrowserCrypto.encryptWithPassphrase({ format: 'hexigrid-standalone-backup', version: 1, state: backup }, passphrase);
      return { envelope, filename: `hexigrid-browser-backup-${new Date().toISOString().slice(0, 10)}.json` };
    }
    if (['/api/backup/import', '/api/backup/rollback'].includes(pathname) && method === 'POST') {
      const body = bodyOf(options);
      const importing = pathname === '/api/backup/import';
      const googleWorkspace = importing && (body.googleWorkspace === true || body.envelope?.purpose === 'google-workspace');
      const subject = googleWorkspace ? googleWorkspaceOwner : null;
      const authorize = current => {
        if (googleWorkspace) {
          if (subject !== googleWorkspaceOwner || !googleWorkspaceRestoreAvailable(current) || current.localRestoreVersion !== state.localRestoreVersion) {
            failure(409, 'The Google workspace changed. Your local data was kept.');
          }
          if (!canRestoreGoogleWorkspace(current) && (body.confirmReplace !== true || body.approved !== true)) {
            failure(409, 'Confirm restoring over this device’s workspace first.');
          }
          return;
        }
        if (current.localRestoreVersion !== state.localRestoreVersion) failure(409, 'The workspace was replaced. Open backup recovery again.');
        if (current.settings.approvalPolicy !== state.settings.approvalPolicy) {
          failure(409, 'Workspace permissions changed. Open backup recovery again.');
        }
        if (current.settings.approvalPolicy !== 'full' && body.approved !== true) {
          failure(409, 'Approve replacing the local workspace.', { approvalRequired: true });
        }
      };
      authorize(state);
      let replaced, workspaceRecordBase;
      if (importing) {
        if (!googleWorkspace && body.confirmReplace !== true) failure(409, 'Confirm replacement before restoring this backup.');
        const { envelope } = body;
        const rounds = envelope?.iterations ?? window.HexiGridBrowserCrypto.ITERATIONS;
        const purpose = googleWorkspace ? 'google-workspace' : 'backup';
        if (envelope?.format !== 'hexigrid-browser-vault' || envelope.purpose !== purpose ||
            !Number.isSafeInteger(rounds) || rounds < 1 || rounds > 1_200_000 ||
            (googleWorkspace && (envelope.iterations !== window.HexiGridBrowserCrypto.ITERATIONS || typeof body.passphrase !== 'string' || body.passphrase.length < 12 || body.passphrase.length > 400))) {
          failure(400, 'This backup has an unsupported encryption format.');
        }
        let decoded;
        try { decoded = await window.HexiGridBrowserCrypto.decryptWithPassphrase(envelope, String(body.passphrase || ''), purpose); }
        catch (error) {
          if (googleWorkspace) failure(400, 'That workspace password is incorrect or the backup is damaged.', { code: 'GOOGLE_WORKSPACE_PASSWORD' });
          throw error;
        }
        const incoming = googleWorkspace ? decoded : decoded?.state;
        const object = value => value && typeof value === 'object' && !Array.isArray(value);
        if ((!googleWorkspace && (decoded?.format !== 'hexigrid-standalone-backup' || decoded.version !== 1)) || !object(incoming?.settings) ||
            !Array.isArray(incoming.agents) || !Array.isArray(incoming.providers)) failure(400, 'This backup does not contain valid HexiGrid browser data.');
        if (googleWorkspace && incoming.settings.auth?.googleSubject !== subject) failure(403, 'This backup belongs to a different Google account.');
        const defaults = initialState();
        const restoreState = { ...defaults, ...incoming };
        delete restoreState.googleWorkspaceSync;
        delete restoreState.googleWorkspaceRecords;
        for (const [field, fallback] of Object.entries(defaults)) {
          if (Array.isArray(fallback) && (!Array.isArray(restoreState[field]) || restoreState[field].some(item => !object(item)))) {
            failure(400, 'This backup contains damaged workspace records.');
          }
        }
        if (googleWorkspace && incoming.backup?.format === 'hexigrid-local-data') {
          // Desktop proposals use host provenance and can include operations
          // the phone review queue cannot execute. Keep them in their native form.
          restoreState.desktopMemoryProposals = restoreState.memoryProposals;
          restoreState.memoryProposals = [];
        }
        if (restoreState.memoryFacts.length) await window.HexiGridAndroidOwnerMemory?.validateFactBackup?.(restoreState.memoryFacts);
        if (restoreState.memoryProposals.length) await window.HexiGridAndroidOwnerMemory?.validateProposalBackup?.(restoreState.memoryProposals);
        restoreState.settings = { ...state.settings, ...incoming.settings, auth: state.settings.auth, autoStart: false,
          approvalPolicy: state.settings.approvalPolicy,
          sync: defaults.settings.sync, plugins: defaults.settings.plugins };
        for (const room of restoreState.rooms) delete room.approvalPolicy;
        restoreState.providers = incoming.providers.map(({ secret, credentialRef, ...provider }) => ({ ...provider, secret: '' }));
        if (googleWorkspace) {
          const { restoredWorkspaceDocuments } = await import('/workspace-documents.mjs');
          restoreState.workspaceDocuments = restoredWorkspaceDocuments(incoming);
          restoreState.settings.setupAcknowledged = true;
          restoreState.providers = restoreState.providers.map(provider => ({ ...provider, hasKey: false,
            kind: provider.kind || 'browser-cloud', ...(provider.local && !provider.browser ? { enabled: false } : {}),
          }));
          restoreState.rooms = restoreState.rooms.map(room => ({ ...room, pendingHandoffs: [], replyChain: null }));
          restoreState.tasks = restoreState.tasks.map(task => ({ ...task, status: 'paused', nextRunAt: null }));
          window.HexiGridChatWorkMode?.initializeChatWorkModes(restoreState);
          if (body.googleWorkspaceFileId !== undefined) {
            const { googleWorkspaceCheckpoint, googleWorkspaceFingerprint, projectGoogleWorkspaceBackupRecords } = await import('/google-workspace-backup.mjs');
            restoreState.googleWorkspaceSync = googleWorkspaceCheckpoint(subject,
              body.googleWorkspaceFileId, await googleWorkspaceFingerprint(restoreState));
            workspaceRecordBase = await projectGoogleWorkspaceBackupRecords(incoming);
          }
        }
        replaced = await vault().replaceFromBackup(restoreState, authorize);
      } else {
        replaced = await vault().undoBackupRestore(authorize);
      }
      const keys = deviceProviderKeys();
      if (replaced?.agentProfileSync?.subject && keys) {
        const { agentProfileSyncKeyRef } = await import('/agent-profile-sync.mjs');
        const retired = agentProfileSyncKeyRef(replaced, replaced.agentProfileSync.subject);
        if (retired) await keys.remove(retired);
      }
      return { ok: true, state: await publicState(requireUnlocked()), ...(workspaceRecordBase && { workspaceRecordBase }) };
    }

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

  window.HexiGridStandalone = Object.freeze({ request, resolveMediaUrl, shouldFallback, isActive: () => active,
    isTemporarySession: () => temporaryGoogleWorkspace,
    workspaceStorage: () => {
      if (!temporaryGoogleWorkspace) return window.localStorage;
      const preferences = temporaryPreferences;
      return {
        getItem: key => preferences.get(key) ?? null,
        setItem: (key, value) => { if (preferences === temporaryPreferences) preferences.set(key, value); },
        removeItem: key => preferences.delete(key),
      };
    },
    activate: () => { active = true; } });
})();
