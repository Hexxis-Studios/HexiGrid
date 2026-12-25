(() => {
  const vault = () => window.HexiGridBrowserVault;
  const providerApi = () => window.HexiGridBrowserProviders;
  const providerRequiresKey = address => ['opencode.ai', 'api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com',
    'router.huggingface.co', 'api.deepseek.com', 'api.z.ai', 'api.x.ai'].includes(new URL(address).hostname.toLowerCase());
  const agentSkillSchema = () => window.HexiGridSkillSchema || import('/agent-skills.mjs');
  const agentSkillContext = () => window.HexiGridAgentSkillContext || import('/agent-skill-context.mjs');
  const staticArchive = typeof document !== 'undefined' && document.currentScript?.hasAttribute?.('data-standalone');
  let active = Boolean(window.hexigridGuest || staticArchive);
  if (staticArchive) window.HexiGridConnectivity?.markOnline();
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
  let browserGoogleScope;
  const androidWorkspaceScope = () => temporaryGoogleWorkspace ? 'temporary' : window.HexiGridGoogle?.native
    ? window.HexiGridPreferences?.getItem(androidWorkspacePreference) || '' : browserGoogleScope;
  const deviceProviderKeys = () => temporaryGoogleWorkspace ? null : window.HexiGridAndroidProviderKeys;
  let mcpSession;
  let destinations;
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
  let mediaCreation;
  let providerLimitsPromise = null;
  let budgetWritePending = false;
  let providerMigration = null;
  let androidAgentLinkPromise = null;
  const browserUsageReservations = new Map();
  const BROWSER_USAGE_RESERVATION_TTL_MS = 15 * 60 * 1000;
  let usageReservationWriteTail = Promise.resolve();

  const workModes = [
    ['converse', 'Converse', 'Chat and recall private memories. Review proposed memories before saving.', ['conversation']],
    ['setup', 'Connect', 'Set up accounts, models, plugins, and devices. Agent work remains paused.', ['conversation', 'read_local', 'network_read', 'write_workspace']],
    ['plan', 'Plan', 'Inspect allowed information and produce a plan. No writes, execution, delegation, or external changes.', ['conversation', 'read_local', 'network_read']],
    ['goal', 'Goal', 'Pursue a named outcome persistently within available browser capabilities.', ['conversation', 'read_local', 'network_read', 'write_workspace']],
    ['sketch', 'Sketch', 'Create drafts and previews without changing connected services.', ['conversation', 'read_local', 'generate_media']],
    ['research', 'Research', 'Gather and compare information and preserve citations.', ['conversation', 'read_local', 'network_read']],
    ['build', 'Build', 'Use capabilities available safely in this browser.', ['conversation', 'read_local', 'network_read', 'write_workspace', 'self_modify']],
    ['watch', 'Watch', 'Monitor while this browser remains open.', ['conversation', 'read_local', 'network_read']]
  ].map(([id, label, description, capabilities]) => ({ id, label, description,
    capabilities: [...capabilities, 'read_own_memory', ...(id === 'plan' ? [] : ['write_own_memory'])] }));
  const approvalProfiles = [
    { id: 'ask', label: 'Always ask', shortLabel: 'Always ask', description: 'Pause before every action outside conversation.' },
    { id: 'review', label: 'Review', shortLabel: 'Review', description: 'Proceed with routine work and ask before sensitive or difficult-to-reverse actions.' },
    { id: 'full', label: 'Full access', shortLabel: 'Full access', description: 'Proceed without per-action prompts inside existing browser scopes.' }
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
    const same = current.title === title || (current.title && value.id === (current.id || 'active-goal'));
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
        brand: 'HexiGrid', model: '', modelPolicy: 'free-and-plans', approvalPolicy: 'review',
        activeGoal: { id: null, title: '', status: 'idle', createdAt: null, updatedAt: null, completedAt: null }, goalHistory: [], subagents: { enabled: false, maxConcurrent: 1, inheritPolicy: true },
        communicationGuide: communicationDefaults(), owner: { displayName: 'Owner', avatarImage: '' },
        sync: { enabled: false, provider: 'google-drive', status: 'unavailable_in_standalone_browser', encrypted: true, configured: false, lastSyncAt: null },
        auth: { configured: true, provider: 'browser-passcode' }, plugins: { grants: {} }, autoStart: false, setupAcknowledged: false
      },
      agents: [], rooms: [], activity: [], usage: [], providers: [], receipts: [], memories: [], memoryFacts: [], memoryProposals: [], tasks: [], taskRuns: [],
      plugins: [], pluginPublishers: [], mcpServers: [], media: [], linkedAgentMedia: [], runnerProfiles: [], harnessConnections: [], liveTranscripts: [], deletedLiveTranscripts: [], agentSkills: [],
      evaluationCases: [], evaluationRuns: []
    };
  }

  function failure(status, message, extra = {}) {
    const error = new Error(message);
    error.status = status;
    error.body = { error: message, ...extra };
    throw error;
  }

  let deviceTasks;
  async function taskWorkspace() {
    if (deviceTasks) return deviceTasks;
    const tasks = await import('/standalone-tasks.mjs');
    if (deviceTasks) return deviceTasks;
    const controller = tasks.createDeviceTasks({
      id, now, failure, read: () => requireUnlocked(), receipt: addReceipt, activity: addActivity,
      write: apply => {
        const generation = authGeneration;
        return vault().writeProjection(current => {
          apply(current);
          current.taskBoardRevision = crypto.randomUUID();
          return current;
        }, () => {
          if (generation !== authGeneration || closingWorkspace ||
              (googleWorkspaceOwner && googleWorkspaceOwner !== window.HexiGridGoogle?.current()?.uid)) {
            failure(409, 'The task workspace closed.');
          }
        }, undefined, { queueIfBusy: true });
      },
      modelFor: taskModel, complete: completeDeviceTask,
      changed: error => window.dispatchEvent?.(new CustomEvent('hexigrid:tasks-changed', { detail: error?.message }))
    });
    document.addEventListener('visibilitychange', controller.resume);
    window.addEventListener('pageshow', controller.resume);
    return deviceTasks = { ...controller, snapshot: tasks.taskSnapshot };
  }

  function taskModel(state, agentId, task) {
    const agent = state.agents.find(item => item.id === agentId);
    if (!agent) failure(409, 'Select an agent for this task.');
    if (task.sourceLinkId || task.startConversations || task.triggerMode === 'webhook')
      failure(409, 'This task uses an incoming connection on its original host.');
    if ((state.agentLinks || []).some(link => link.agentId === agentId && link.status === 'connected' &&
        link.purpose !== 'profile-return' && link.capabilities?.includes('messages')))
      failure(409, 'This agent answers through Link. Choose an agent with a model connected on this device for the task.');
    const provider = selectedChatProvider(state, agent.model);
    if (provider.apiStyle === 'chatgpt-plan' && task.maxTokensPerRun)
      failure(422, 'This plan cannot enforce a per-run token ceiling. Choose another model or clear the ceiling.');
    return provider;
  }

  function taskOutputLimit(messages, limit) {
    if (limit == null) return undefined;
    const input = messages.map(message => message.role + '\n' + message.content).join('\n\n');
    const left = limit - Math.ceil(new TextEncoder().encode(input).byteLength / 4);
    if (left < 1) failure(422, 'Increase the per-run token ceiling to cover the instructions and reply.');
    return left;
  }

  async function completeDeviceTask(options) {
    const { model, agentId, messages, signal, dispatchGuard, maxTokensPerRun } = options;
    const state = requireUnlocked();
    const route = routeForModel(state, model);
    if (route?.provider.kind !== 'browser-webllm') return completeProviderWithUsage(options);
    if (!window.HexiGridOnDevice?.complete) failure(409, 'The on-device model is unavailable.');
    dispatchGuard(state);
    const result = await window.HexiGridOnDevice.complete({ modelId:route.model, model, agentId, messages, signal,
      maxOutputTokens:taskOutputLimit(messages, maxTokensPerRun) });
    if (!result.usageReservationId) return result;
    await serializeUsageReservation(async () => {
      const current = requireUnlocked();
      dispatchGuard(current);
      settleBrowserUsage(current, { ...result, reservationId:result.usageReservationId, model, agentId, outputText:result.content });
      await save(current);
    });
    return { ...result, usageRecorded:true };
  }

  function invalidateWorkspaceSession() {
    destinations?.close();
    destinations = undefined;
    mcpSession?.close();
    mcpSession = undefined;
    deviceTasks?.stop();
    if (typeof Event === 'function') window.dispatchEvent?.(new Event('hexigrid:keys-lock'));
    const generation = authGeneration;
    authGeneration++;
    for (const runtime of deviceAccountRuntimes.values()) void runtime.then(({ signin }) => signin.cancel(generation), () => {});
    if (chatGPTAttempt) {
      chatGPTAttempt = undefined;
      void chatGPTPlugin()?.cancel().catch(() => {});
    }
    for (const turn of roomTurns.values()) turn.controller.abort();
    mediaCreation?.controller.abort();
    mediaCreation = undefined;
    roomTurns.clear();
    browserUsageReservations.clear();
    return authGeneration;
  }

  const getViews = new Map([
    ['/api/workspace-sync/records', 'syncRead'],
    ['/api/bootstrap', 'bootstrap'], ['/api/agents', 'agents'], ['/api/rooms', 'rooms'],
    ['/api/models', 'models'], ['/api/agent-action-records', 'receipts'], ['/api/live/transcripts', 'transcripts'],
    ['/api/usage/budget', 'budget'], ['/api/search', 'search'],
  ]);
  const readOnlyViews = new WeakSet();
  function requireUnlocked(recordRead, view) {
    if (closingWorkspace) failure(401, 'This workspace is closing.', { authRequired: true });
    if (googleWorkspaceOwner && window.HexiGridGoogle?.current()?.uid !== googleWorkspaceOwner) {
      invalidateWorkspaceSession();
      googleWorkspaceOwner = null;
      vault().lock();
      closeTemporaryWorkspace();
      failure(401, 'Continue with the Google account linked to this workspace.', { authRequired: true });
    }
    try {
      if (Array.isArray(recordRead)) return vault().readAgentRecords(recordRead[1], recordRead[2]);
      const projected = view && vault().readView;
      const state = projected ? vault().readView(view) : vault().read(recordRead);
      if (projected) readOnlyViews.add(state);
      stateSessions.set(state, authGeneration);
      if (recordRead) return state;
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
    const { searchWorkspaceDocuments, workspaceDocument, workspaceDocumentDigest, workspaceDocumentKey, workspaceDocumentPath } = await import('/workspace-documents.mjs');
    const values = state.workspaceDocuments || [];
    if (url.pathname === '/api/workspace/search' && method === 'POST') {
      const query = bodyOf(options)?.query;
      const phrase = typeof query === 'string' ? query.trim() : '';
      if (phrase.length < 2 || phrase.length > 240) failure(400, 'Search text must be between 2 and 240 characters.');
      return searchWorkspaceDocuments(values, phrase);
    }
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
    if (method === 'PUT' && path.startsWith('agent-files/')) {
      const { agentFilePath } = await import('/workspace-agent-files.mjs');
      if (agentFilePath(path)) failure(403, 'Synced agent attachments are read-only. Save a copy outside the agent files folder.');
    }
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
    if (safe.kind === 'browser-webllm') {
      const retired = new Set((safe.modelMeta || []).filter(retiredAppModel).map(model => model.id));
      safe.modelIds = (safe.modelIds || []).filter(id => !retired.has(id) && !retiredAppModel(id));
      if (safe.modelMeta) safe.modelMeta = safe.modelMeta.filter(model => !retired.has(model.id));
      if (safe.retired || (!safe.modelIds.length && (retired.size || provider.modelIds?.some(retiredAppModel)))) {
        Object.assign(safe, { modelIds: [], modelMeta: [], retired: true, enabled: false, local: false, invalid: true, lastError: retiredAppMessage });
      }
    }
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

  const retiredAppMessage = 'This app connection has been retired. Pair Link for Muse or iLands, or choose a supported model.';

  function retiredAppModel(meta) {
    const id = typeof meta === 'string' ? meta : meta?.id || meta?.model_id;
    return meta?.kind === 'android-app' || meta?.androidApp === true || clean(id) === 'meta-ai-app';
  }

  function routeForModel(state, modelId) {
    const match = String(modelId || '').match(/^provider:([^:]+):(.+)$/);
    if (!match) return null;
    const provider = state.providers.find((item) => item.id === match[1]);
    if (provider?.kind === 'browser-webllm' && (provider.retired || retiredAppModel(match[2]) ||
        provider.modelMeta?.some(item => item.id === match[2] && retiredAppModel(item)))) {
      failure(409, retiredAppMessage, { code: providerModelUnavailableCode });
    }
    const capabilities = Array.isArray(provider?.capabilities) ? provider.capabilities : ['chat'];
    return provider && capabilities.includes('chat') && !window.HexiGridCreationRoutes?.mediaOnly(provider, match[2])
      ? { provider, model: match[2] } : null;
  }

  const unavailableProviderModel = 'The assigned model is unavailable on this device. Reconnect its account in Connections or choose an available model in the agent profile.';
  const providerModelUnavailableCode = 'PROVIDER_MODEL_UNAVAILABLE';

  function assertAvailableAccountModel(state, route) {
    if (!route?.provider || !usesAccountSignIn(route.provider.apiStyle)) return;
    const { provider, model } = route;
    if (!provider.enabled || provider.invalid || provider.requiresLocalApproval || !provider.credentialRef ||
        !provider.modelIds?.includes(model) || !window.HexiGridModelCostPolicy.providerAllowed(state.settings.modelPolicy, provider)) {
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

  function selectedChatProvider(state, model) {
    const route = routeForModel(state, model);
    const provider = route?.provider;
    if (!provider?.enabled || provider.requiresLocalApproval || provider.invalid ||
        !Array.isArray(provider.modelIds) || !provider.modelIds.includes(route.model) ||
        !window.HexiGridModelCostPolicy.providerAllowed(state.settings.modelPolicy, provider) ||
        (provider.kind !== 'browser-webllm' && (!URL.canParse(provider.baseUrl) ||
          (providerRequiresKey(provider.baseUrl) && !provider.credentialRef && !provider.secret?.trim())))) {
      failure(400, 'The selected model is unavailable. Choose an available model.');
    }
    return provider;
  }

  async function continueDetachedProfile(state, agentId, body) {
    if (body?.approved !== true || body.acceptPartialSync !== true) {
      failure(409, 'Confirm continuing with only the records saved on this device.', { approvalRequired: true });
    }
    if (body.disconnected !== true || body.linkId !== undefined || body.reviewedSyncAt !== undefined ||
        typeof body.reviewedProfileAt !== 'string' || typeof body.model !== 'string' || !body.model.trim() ||
        (body.modelReasoningEffort !== undefined && typeof body.modelReasoningEffort !== 'string') ||
        [body.codexPoolAccountId, body.codexPoolWorkspaceRef].some(value => value !== undefined && value !== '')) {
      failure(400, 'Review the disconnected profile and choose a chat model on this device.');
    }
    const original = state.agents.find(agent => agent.id === agentId);
    if (!original) failure(404, 'Agent not found.');
    const provider = selectedChatProvider(state, body.model);
    if (!['browser-cloud', 'browser-webllm'].includes(provider.kind)) failure(400, unavailableProviderModel);
    const phone = await androidAgentLink();
    const checkPhone = phone && await phone.detachedProfileGuard(agentId);
    const authorize = current => {
      if (stateSessions.get(state) !== authGeneration || state.localRestoreVersion !== current.localRestoreVersion ||
          (googleWorkspaceOwner && !googleWorkspaceRestoreAvailable(current))) {
        failure(409, 'The workspace changed. Reopen the profile.');
      }
      const agent = current.agents.find(item => item.id === agentId);
      if (!['agent-link', 'ilands-link'].includes(agent?.transport) || agent.transport !== original.transport ||
          agent.continuityLineage?.id !== original.continuityLineage?.id ||
          (agent.updatedAt || agent.createdAt || '') !== body.reviewedProfileAt) {
        failure(409, 'The saved profile changed. Review it again before switching.');
      }
      checkPhone?.();
      const links = (current.agentLinks || []).filter(link => link.agentId === agentId && link.purpose !== 'profile-return');
      if (links.some(link => link.restoreLinkSyncPending)) failure(409, 'Finish restoring this Link, or remove the connection on its host and sync again.');
      if (links.some(link => !['revoked', 'stale'].includes(link.status))) {
        failure(409, 'Disconnect the Link on its host, then sync this workspace before choosing a model.');
      }
      const active = selectedChatProvider(current, body.model);
      // Older ChatGPT records gain their browser kind on read in requireUnlocked().
      const kind = active.kind ?? (active.apiStyle === 'chatgpt-plan' ? 'browser-cloud' : undefined);
      if (kind !== provider.kind || active.baseUrl !== provider.baseUrl || active.apiStyle !== provider.apiStyle ||
          active.credentialRef !== provider.credentialRef || active.secret !== provider.secret) {
        failure(409, 'The model connection changed. Review it again before switching.');
      }
      return agent;
    };
    authorize(state);
    // Check the local credential without contacting the provider or refreshing a token.
    if (provider.credentialRef) {
      const temporary = provider.apiStyle === 'chatgpt-plan' ? temporaryChatGPTCredentials
        : provider.apiStyle === 'grok-oauth' ? temporaryGrokCredentials
        : provider.apiStyle === 'huggingface-oauth' ? temporaryHuggingFaceCredentials : null;
      const available = temporaryGoogleWorkspace ? temporary?.has(provider.credentialRef)
        : await deviceProviderKeys()?.get(provider.credentialRef).catch(() => '');
      if (!available) failure(409, unavailableProviderModel);
    } else if (usesAccountSignIn(provider.apiStyle)) failure(409, unavailableProviderModel);
    const modelReasoningEffort = await checkedProviderEffort(state, body.model, body.modelReasoningEffort);
    let agent;
    await vault().writeProjection(current => {
      agent = authorize(current);
      const updatedAt = now();
      if (agent.autonomy) {
        Object.assign(agent.autonomy, { enabled: false, allowMetered: false, allowWakeEmail: false, status: 'Paused' });
        delete agent.autonomy.retry;
      }
      for (const task of current.tasks || []) {
        if (task.agentId !== agentId || !['running', 'waiting_approval'].includes(task.status)) continue;
        Object.assign(task, { status: 'paused', nextRunAt: null, updatedAt,
          lastError: 'Paused after changing the response model. Review this task before resuming.' });
      }
      agent.bindings ||= { identities: [], routes: [], tools: {}, devices: {} };
      agent.bindings.cognition = { model: body.model };
      Object.assign(agent, { transport: 'browser', status: 'local_ready', harness: '', model: body.model, modelReasoningEffort,
        codexPoolAccountId: '', codexPoolWorkspaceRef: '', ilandsChatEmail: false, ilandsChatEmailSender: '', dotWake: null, updatedAt });
      addReceipt(current, { agentId, action: 'agent:continue-independently', capability: 'write_workspace', risk: 'high',
        source: 'owner', detail: `${agent.name} switched to ${body.model} with the same profile and saved records. Automatic work and email wakes are paused.` });
      return current;
    }, authorize);
    return { agent, connection: null };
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
    if (readOnlyViews.has(state)) failure(409, 'Refresh the workspace before saving.');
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

  async function providerSecret(provider, { forChat = false } = {}) {
    const access = sessions => forChat ? sessions.forRequest(provider.credentialRef) : sessions.access(provider.credentialRef);
    const flow = deviceAccountsByStyle.get(provider.apiStyle);
    if (flow) {
      if (!provider.credentialRef || provider.baseUrl !== flow.baseUrl) failure(409, `Connect this ${flow.label} account on this device.`);
      const runtime = await nativeDeviceAccountRuntime(flow.style);
      return access(runtime[temporaryGoogleWorkspace ? 'temporary' : 'protected']);
    }
    if (provider.apiStyle === 'chatgpt-plan') {
      if (!provider.credentialRef) failure(409, 'Connect this ChatGPT account on this device.');
      return access(await chatGPTCredentials());
    }
    const keys = deviceProviderKeys();
    if (provider.credentialRef && keys) return keys.get(provider.credentialRef);
    return provider.secret || '';
  }

  async function chatGPTCredentials() {
    chatGPTSessionStores ||= chatGPTModule().then(({ createChatGPTSessions }) => ({
      temporary: createChatGPTSessions({ read: id => temporaryChatGPTCredentials.get(id),
        write: (id, value) => temporaryChatGPTCredentials.set(id, value), remove: id => temporaryChatGPTCredentials.delete(id), fetcher: chatGPTFetch }),
      protected: createChatGPTSessions({ read: id => window.HexiGridAndroidProviderKeys.get(id, { optional: true }),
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
    if (window.HexiGridCreationRoutes?.isOpenCodeApi(provider)) provider.modelKinds = window.HexiGridCreationRoutes.catalogKinds(result.models);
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
        protected: createSessions({ read: id => window.HexiGridAndroidProviderKeys.get(id, { optional: true }), write: (id, value) => window.HexiGridAndroidProviderKeys.put(id, value),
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
    const owner = state.settings?.owner;
    const hasPersonalSettings = Boolean(owner?.avatarImage || owner?.avatarImageRemoved ||
      (owner?.displayName && owner.displayName !== 'Owner') || state.settings?.neuralMapTypes?.types?.length ||
      state.settings?.activeGoal?.title || state.settings?.goalHistory?.length);
    return googleWorkspaceRestoreAvailable(state) && !state.localRestoreVersion && !state.agentProfileSync?.subject &&
      !state.workspaceAgentProfileSync?.subject && !state.workspaceAgentProfileSync?.disabledFor &&
      !hasPersonalSettings && !state.hasOtherRecords && !state.privateFiles?.files?.length && !state.workspaceDocuments?.length &&
      !Object.keys(initialState()).some(key => Array.isArray(state[key]) && !['activity', 'receipts'].includes(key) && state[key].length);
  }

  let validateAvatarModelBytes, agentFilePath;

  function resolveMediaUrl(source) {
    if (!source?.startsWith('vault-media:') && !source?.startsWith('vault-linked:')) return source;
    if (googleWorkspaceOwner && window.HexiGridGoogle?.current()?.uid !== googleWorkspaceOwner) return '';
    return vault().mediaUrl(source, validateAvatarModelBytes, agentFilePath);
  }

  function attachmentUrl(path, agentId) {
    if (googleWorkspaceOwner && window.HexiGridGoogle?.current()?.uid !== googleWorkspaceOwner) return '';
    return vault().attachmentUrl(path, agentId, agentFilePath);
  }

  function chatAttachmentUrl(roomId, messageId, fileId) {
    if (googleWorkspaceOwner && window.HexiGridGoogle?.current()?.uid !== googleWorkspaceOwner) return '';
    return vault().chatAttachmentUrl(roomId, messageId, fileId);
  }

  function chatOriginal(state, file) {
    const saved = file && /^file-[a-f0-9-]{36}$/.test(file.id) && state.privateFiles?.files?.find(item =>
      item.area === 'media' && item.path === file.id + '.bin' && item.size === file.bytes && item.sha256 === file.sha256);
    if (!saved?.data) failure(404, 'The original file is unavailable on this device. Attach it again.');
    return saved.data;
  }

  function saveChatOriginals(state, message, files, selected) {
    const entries = [...(state.privateFiles?.files || [])];
    message.attachmentRecipients = [...new Set(selected)];
    message.attachments = files.map(({ data, ...file }) => {
      entries.push({ area: 'media', path: file.id + '.bin', size: file.bytes, sha256: file.sha256, data });
      return file;
    });
    state.privateFiles = { ...state.privateFiles, files: entries, areas: [...new Set([...(state.privateFiles?.areas || []), 'media'])],
      totals: { files: entries.length, bytes: entries.reduce((sum, file) => sum + file.size, 0) } };
  }

  function downloadChunk(url, offset) {
    if (googleWorkspaceOwner && window.HexiGridGoogle?.current()?.uid !== googleWorkspaceOwner) failure(403, 'The Google account changed.');
    return vault().downloadChunk(url, offset);
  }

  function activeLineage(agent) {
    const lineage = agent?.continuityLineage;
    return lineage?.activityState === 'active' && lineage.activeAgentId === agent.id ? lineage.id : null;
  }

  function linkedCreations(state) {
    if (!agentFilePath || !state.rooms.some(room => room.messages?.some(message => message.linkedCreation))) return [];
    const lineages = new Map(state.agents.map(agent => [agent.id, activeLineage(agent)]));
    const files = new Map((state.privateFiles?.files || []).filter(file => file.area === 'workspace').map(file => [file.path, file]));
    const items = [];
    for (const room of state.rooms) for (const message of room.messages || []) {
      const creation = message.linkedCreation;
      if (!creation || message.role !== 'agent' || !/^msg-[a-z0-9-]+$/.test(message.id)) continue;
      const path = agentFilePath(creation.file);
      if (!path || lineages.get(message.agentId) !== path.lineageId || files.get(creation.file)?.sha256 !== path.sha256) continue;
      items.push({ id: 'media-' + message.id, type: creation.kind, filename: creation.file.split('/').pop(),
        prompt: creation.title, linkedRecordId: creation.recordId, model: 'Agent Link', creatorId: message.agentId,
        roomId: room.id, messageId: message.id, project: creation.project, createdAt: message.createdAt,
        url: `vault-linked:${message.id}/${path.sha256}` });
    }
    return items;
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
      } else if (!(item.type === 'image' && ['image/png', 'image/jpeg', 'image/webp'].includes(item.mimeType)) &&
                 !(item.type === 'music' && ['audio/mpeg', 'audio/wav'].includes(item.mimeType)) &&
                 !(item.type === 'video' && item.mimeType === 'video/mp4')) continue;
      media.push({ id: item.id, type: item.type, mimeType: item.mimeType, size: item.size, prompt: item.prompt,
        createdAt: item.createdAt, model: item.model, filename: item.filename, creatorId: item.creatorId,
        roomId: item.roomId, messageId: item.messageId, project: item.project, dimension: item.dimension, url });
    }
    if (!agentFilePath && state.privateFiles?.files?.some(file => file.area === 'workspace' && file.path?.startsWith('agent-files/'))) {
      ({ agentFilePath } = await import('/workspace-agent-files.mjs'));
    }
    media.push(...linkedCreations(state));
    if (models.size && !validateAvatarModelBytes) ({ validateAvatarModelBytes } = await import('/avatar-model-bytes.mjs'));
    return {
      settings: { ...state.settings, auth: { configured: true, provider: 'browser-passcode',
        canChangePasscode: !temporaryGoogleWorkspace && !(window.HexiGridGoogle?.native && androidWorkspaceScope()) },
        sync: { ...state.settings.sync, googleWorkspaceRestoreAvailable: googleWorkspaceRestoreAvailable(state),
          canRestoreGoogleWorkspace: canRestoreGoogleWorkspace(state), agentProfilesEnabled: Boolean(state.agentProfileSync?.subject && state.agentProfileSync.subject === window.HexiGridGoogle?.current()?.uid),
          workspaceSyncDisabled: Boolean(googleWorkspaceOwner && state.workspaceAgentProfileSync?.disabledFor === googleWorkspaceOwner),
          workspaceAgentProfilesEnabled: Boolean(googleWorkspaceOwner && state.workspaceAgentProfileSync?.subject === googleWorkspaceOwner) } },
      agents: state.agents.map(agent => ({ ...agent, avatarModel: models.get(agent.avatarModelId) || null })), rooms: await publicRooms(state), activity: state.activity, usage: state.usage,
      usageBudget: providerApi().usageBudgetFeedback(state.settings.tokenBudget7d, state.usage),
      bridge: { runnerInstalled: false, model: state.settings.model, port: null, supportedRunnerHarnesses: [], standaloneBrowser: true,
        roomProjectMemory: Boolean(window.HexiGridAndroidOwnerMemory?.normalizeRoomProject), modelCatalogError: '' },
      policyCatalog: { workModes, approvalProfiles, riskLevels: ['none', 'low', 'medium', 'high', 'critical'] }, modelCatalog: [], harnesses: [], harnessConnections: [],
      providers: state.providers.map(publicProvider), plugins: [], pluginPublishers: [],
      ...(state.tasks?.length || state.taskRuns?.length ? (await taskWorkspace()).snapshot(state) : { tasks: [], taskRuns: [] }),
      runnerProfiles: [], receipts: state.receipts,
      ...(state.mcpServers?.length ? (await import('/device-mcp.mjs')).publicMcp(state) : { mcpServers:[], mcpTasks:[] }),
      media, memories: state.memories, liveTranscripts: state.liveTranscripts || [], backupRecovery: { localRollbackAvailable: Boolean(vault().hasRestorePoint?.()) }, communicationDefaults: communicationDefaults(),
      security: { credentialVaultAvailable: true, localStateEncryption: 'browser-passcode-aes-256-gcm', secretFeaturesAvailable: true, standaloneBrowser: true, notice: window.HexiGridAndroidProviderKeys ? 'Local data is encrypted with your passcode. Provider keys are protected by Android Keystore.' : 'Provider keys and local data are encrypted in this browser with your passcode. The usable key exists only while this page is unlocked.' },
      guide: { steps: ['Create or unlock this browser vault.', 'Connect a direct cloud API or an on-device model.', 'Create an agent and assign a discovered model.', 'Send a test message and review its local receipt.'] }
    };
  }

  function standaloneChatApproval(state, agent, room) {
    const modes = window.HexiGridChatWorkMode;
    const fallback = modes?.agentApprovalPolicy(agent, state.settings.approvalPolicy) ?? state.settings.approvalPolicy;
    return modes?.chatApprovalPolicy(room, fallback) ?? fallback;
  }

  function assertCurrentChatContext(state, agent, room, current) {
    const modes = window.HexiGridChatWorkMode;
    const currentRoom = current.rooms.find(item => item.id === room.id);
    const currentAgent = current.agents.find(item => item.id === agent.id);
    const parent = room.messages.findLast(item => item.role === 'user');
    const latest = currentRoom?.messages.findLast(item => item.role === 'user');
    // The vault's chatModeRevision protects whole-state writes. A read only depends on this responder and chat.
    if (current.localRestoreVersion !== state.localRestoreVersion || current.ownerMemoryVersion !== state.ownerMemoryVersion ||
        !currentRoom || currentRoom.archived || !currentAgent || !currentRoom.agentIds.includes(agent.id) ||
        currentAgent.model !== agent.model || (currentAgent.useMemories === false) !== (agent.useMemories === false) ||
        (currentRoom.memoryProjectId || null) !== (room.memoryProjectId || null) ||
        latest?.id !== parent?.id || JSON.stringify(latest?.attachments) !== JSON.stringify(parent?.attachments) ||
        JSON.stringify(latest?.attachmentRecipients) !== JSON.stringify(parent?.attachmentRecipients) ||
        modes?.chatWorkMode(currentRoom) !== modes?.chatWorkMode(room) ||
        standaloneChatApproval(current, currentAgent, currentRoom) !== standaloneChatApproval(state, agent, room)) {
      failure(409, 'The chat, agent access or saved Memory changed. Send the message again.', { code: 'BROWSER_TURN_CHANGED' });
    }
  }

  async function standaloneChatMemory(state, agent, room, latestUserMessage) {
    let skillText = '';
    const canRead = window.HexiGridChatWorkMode?.chatPermitsRead(room, standaloneChatApproval(state, agent, room)) ?? true;
    const lineage = agent.continuityLineage;
    if (canRead && lineage?.activityState === 'active' && lineage.activeAgentId === agent.id &&
        state.agents.filter(item => item?.continuityLineage?.id === lineage.id && item.continuityLineage.activityState === 'active').length === 1) {
      const [skillSchema, skillContext] = await Promise.all([agentSkillSchema(), agentSkillContext()]);
      const currentSkills = skillSchema.listAgentSkills(state.agentSkills || [], { agentId: agent.id, lineageId: lineage.id, forGuidance: true });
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
    window.HexiGridAndroidContent?.check(parent?.content);
    if (parent && (parent.memoryProjectId || null) !== (room.memoryProjectId || null)) {
      failure(409, 'The chat’s Memory project changed. Send the message again.', { code: 'BROWSER_TURN_CHANGED' });
    }
    const memoryContext = await standaloneChatMemory(state, agent, room, parent?.content || '');
    signal?.throwIfAborted();
    const checkContext = current => {
      dispatchGuard?.(current);
      assertCurrentChatContext(state, agent, room, current);
    };
    let messages = window.HexiGridBrowserChat?.browserAgentMessages
      ? window.HexiGridBrowserChat.browserAgentMessages({ agent, room, settings: state.settings, memories: state.memories,
        memoryContext, runtimeBinding: window.HexiGridAgentRuntimeContext?.modelRoute(route, route.provider) })
      : [{ role: 'system', content: `You are ${agent.name}. ${agent.instructions || ''}` }, ...room.messages
        .filter(message => message.role === 'user' || message.role === 'agent' && message.delivery !== 'completed-link')
        .slice(-18).map(message => ({ role: message.role === 'user' ? 'user' : 'assistant', content: message.content }))];
    if (discussionGuidance) {
      const systemMessage = messages.find(item => item.role === 'system');
      if (systemMessage && typeof systemMessage.content === 'string') systemMessage.content += `\n\n${discussionGuidance}`;
      else messages.unshift({ role: 'system', content: discussionGuidance });
    }
    if (parent?.attachments?.length && parent.attachmentRecipients?.includes(agent.id)) {
      if (imageDataUrl) failure(422, 'Send the live frame and attached files in separate messages.');
      const files = parent.attachments.map(file => ({ ...file, data: chatOriginal(state, file) }));
      const input = await window.HexiGridBrowserChat.prepareModelAttachments(files);
      signal?.throwIfAborted();
      window.HexiGridBrowserChat.attachModelFiles(messages, parent, agent.id, input);
    } else if (imageDataUrl) {
      const lastUser = [...messages].reverse().find((message) => message.role === 'user');
      if (!lastUser) throw new Error('A frame needs a user message.');
      lastUser.content = [{ type: 'text', text: `${lastUser.content}\n\nThe owner deliberately attached one current camera or screen frame. Describe only what is visible and do not infer hidden details.` }, { type: 'image_url', image_url: { url: imageDataUrl } }];
    }
    if (Number.isSafeInteger(route.provider.maxInputTokens) && route.provider.maxInputTokens > 0) {
      messages = window.HexiGridBrowserChat?.fitRoomMessages?.(messages, route.provider.maxInputTokens * 4) ?? messages;
    }
    return { ...await completeProviderWithUsage({ model: agent.model, agentId: agent.id, messages, source: 'direct-browser', signal, trace, dispatchGuard: checkContext }), source: 'direct-browser' };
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
        const parent = body.parentMessageId && state.rooms.find(item => item.id === body.roomId)?.messages.find(item => item.id === body.parentMessageId && item.role === 'user');
        if (state.settings.tokenBudget7d && parent?.attachmentRecipients?.includes(body.agentId) && parent.attachments?.some(file => file.mimeType.startsWith('image/'))) {
          failure(422, 'The token budget cannot count on-device image input. Remove the images or choose another connection.');
        }
        return null;
      } });
  }

  async function reserveProviderUsage({ model, agentId, messages, source = 'direct-browser', signal, trace = {}, taskLimit }) {
    const inputText = messages.map(item => `${item.role || 'user'}\n${typeof item.content === 'string' ? item.content : '[non-text content]'}`).join('\n\n');
    return reserveUsageRow({ model, agentId, inputText, maxOutputTokens: 4096, source, signal, trace, validate: state => {
        const route = routeForModel(state, model);
        if (!route || route.provider.kind !== 'browser-cloud' || (Array.isArray(route.provider.capabilities) && !route.provider.capabilities.includes('chat'))) failure(400, 'Choose a connected direct API model with chat access.');
        assertAvailableAccountModel(state, route);
        const budget = providerApi().usageBudgetFeedback(state.settings.tokenBudget7d, state.usage);
        if (route.provider.apiStyle === 'chatgpt-plan' && (budget.limit != null || route.provider.maxOutputTokens !== undefined || taskLimit != null)) {
          failure(422, 'This ChatGPT plan connection cannot enforce an output-token limit. Select another model or clear the token limit.', { code: 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED' });
        }
        if (budget.limit !== null && messages.some(item => typeof item.content !== 'string')) {
          failure(422, 'The configured token limit cannot bound image or structured message input on this provider route. Remove it or clear the limit.');
        }
        return { maxOutputTokens: Math.min(route.provider.maxOutputTokens ?? 4096, taskLimit ?? Infinity) };
      } });
  }

  async function completeProviderWithUsage({ model, agentId = null, messages, source = 'direct-browser', signal, trace = {}, dispatchGuard, maxTokensPerRun }) {
    const initial = requireUnlocked();
    const policy = window.HexiGridAndroidContent;
    if (policy) {
      policy.checkMessages(messages);
      const [first, ...rest] = messages;
      if (first?.role === 'system' && typeof first.content === 'string') {
        if (!first.content.startsWith(policy.guidance)) messages = [{ ...first, content: policy.guidance + '\n' + first.content }, ...rest];
      } else messages = [{ role: 'system', content: policy.guidance }, ...messages];
    }
    dispatchGuard?.(initial);
    const assigned = initial.agents.find(agent => agent.id === agentId && agent.model === model);
    if (assigned?.modelReasoningEffort) await checkedProviderEffort(initial, model, assigned.modelReasoningEffort);
    const taskLimit = taskOutputLimit(messages, maxTokensPerRun);
    const reservation = await reserveProviderUsage({ model, agentId, messages, source, signal, trace, taskLimit });
    const dispatchStartedAt = Date.now();
    try {
      signal?.throwIfAborted();
      const route = routeForModel(requireUnlocked(), model);
      if (!route || route.provider.kind !== 'browser-cloud' || (Array.isArray(route.provider.capabilities) && !route.provider.capabilities.includes('chat'))) {
        failure(409, 'The selected provider route changed before dispatch. Refresh and retry.');
      }
      const { credentialRef, baseUrl, apiStyle, id: providerId } = route.provider;
      const generation = authGeneration;
      const check = () => {
        signal?.throwIfAborted();
        const current = requireUnlocked();
        dispatchGuard?.(current);
        if (dispatchGuard || usesAccountSignIn(apiStyle)) {
          const active = routeForModel(current, model);
          assertAvailableAccountModel(current, active);
          if (generation !== authGeneration || !active || active.model !== route.model ||
              active.provider.id !== providerId || active.provider.apiStyle !== apiStyle ||
              active.provider.credentialRef !== credentialRef || active.provider.baseUrl !== baseUrl) {
            failure(409, 'The provider authorization changed before dispatch.');
          }
        }
      };
      const secret = await providerSecret(route.provider, { forChat: true });
      check();
      const savedAgent = requireUnlocked().agents.find(agent => agent.id === agentId && agent.model === model);
      const options = { signal, reasoningEffort: savedAgent?.modelReasoningEffort || '', ...(reservation.reservationId || taskLimit != null ? { maxOutputTokens: reservation.outputTokenLimit } : {}) };
      const send = async token => apiStyle === 'chatgpt-plan'
        ? (await chatGPTModule()).completeWithChatGPTPlan(token, { ...options, model: route.model, input: messages, fetcher: chatGPTFetch })
        : providerApi().complete(route.provider, token, route.model, messages, options);
      const result = secret?.recover
        ? await (await import('/oauth-sessions.mjs')).withAccountRecovery({ ...secret, check, signal }, send)
        : await send(secret);
      signal?.throwIfAborted();
      const elapsedMs = Math.max(0, Date.now() - dispatchStartedAt);
      const content = policy?.filter(result.content) ?? result.content;
      if (!reservation.reservationId) return { ...result, content, elapsedMs };
      const usage = await serializeUsageReservation(async () => {
        signal?.throwIfAborted();
        const latest = requireUnlocked();
        const row = settleBrowserUsage(latest, { reservationId: reservation.reservationId, model, agentId,
          inputTokens: result.inputTokens, outputTokens: result.outputTokens, outputText: result.content, elapsedMs });
        await save(latest);
        return row;
      });
      return { ...result, content, elapsedMs, usageRecorded: true, usageId: usage?.id || null };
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

  // The browser vault returns detached snapshots. Never overwrite a revision
  // committed while the evaluation was awaiting a digest or a provider.
  function evaluationSkillSnapshot(state, agentId, skillId) {
    const lineage = state.agents.find(item => item.id === agentId)?.continuityLineage;
    const skills = state.agentSkills?.filter(item => item.agentId === agentId && item.lineageId === lineage?.id) || [];
    const record = skills.find(item => item.id === skillId);
    if (!record || !lineage?.id || lineage.activityState !== 'active' || lineage.activeAgentId !== agentId ||
        state.agents.filter(item => item.continuityLineage?.id === lineage.id && item.continuityLineage.activityState === 'active').length !== 1)
      failure(409, 'This skill needs one active continuity identity for the selected agent.');
    return { record, generation: lineage.generation, value: JSON.stringify([lineage.generation, lineage.activatedAt, skills]) };
  }

  async function handleEvaluations(pathname, method, options, state) {
    if (!pathname.startsWith('/api/evaluations')) return null;
    const generation = stateSessions.get(state), restoreVersion = state.localRestoreVersion;
    const currentState = () => {
      const current = requireUnlocked();
      if (generation !== authGeneration || current.localRestoreVersion !== restoreVersion)
        failure(409, 'The workspace changed during this evaluation. Open it again before continuing.');
      return current;
    };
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
      taskCompletion: run.taskCompletion === true,
      candidateProfile: publicCandidateProfile(run.candidateProfile),
      comparisonComplete: profileSchema.evaluationRunComplete(run),
      candidateProfileReady: profileSchema.isEvaluationProfileCandidateReady(run),
      candidateSkillReady: profileSchema.isEvaluationSkillCandidateReady(run) && /^[a-f0-9]{64}$/.test(run.skillRevisionFingerprint || '') &&
        (run.skillRestoreVersion ?? null) === (restoreVersion ?? null),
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
      candidateSkill: profileSchema.publicEvaluationSkill(run.candidateSkill),
      caseSetFingerprint: /^[a-f0-9]{64}$/i.test(run.caseSetFingerprint || '') ? run.caseSetFingerprint : '',
      memoryContextFingerprints: run.memoryContextFingerprints && typeof run.memoryContextFingerprints === 'object'
        ? Object.fromEntries(Object.entries(run.memoryContextFingerprints).filter(([caseId, fingerprint]) => safeCaseId(caseId) && /^[a-f0-9]{64}$/i.test(fingerprint))) : {},
      modelRouteFingerprints: run.modelRouteFingerprints && typeof run.modelRouteFingerprints === 'object' ? Object.fromEntries(Object.entries(run.modelRouteFingerprints).filter(([model, fingerprint]) => typeof model === 'string' && /^[a-f0-9]{64}$/i.test(fingerprint))) : {},
      finishedAt: run.finishedAt, results: (run.results || []).map(result => ({
        model: String(result.model || run.model || '').slice(0, 300), variant: result.variant === 'candidate' ? 'candidate' : run.taskCompletion ? 'task' : 'current', caseId: result.caseId, caseName: String(result.caseName || '').slice(0, 120), status: result.status,
        ...(run.taskCompletion && { taskId:result.taskId, taskRunId:result.taskRunId, reviewRunId:result.reviewRunId, reviewerAgentId:result.reviewerAgentId }),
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
    if (pathname === '/api/evaluations/task-result' && method === 'POST') {
      const body = bodyOf(options);
      checkPolicy('read_local', 'low', body.approved === true);
      const { evaluateSavedTask } = await import('/task-workboard.mjs');
      currentState();
      const result = await evaluateSavedTask(body, { state, id, now, publicRun, retainEvaluationRuns:profileSchema.retainEvaluationRuns,
        addReceipt: value => addReceipt(state, value), addActivity: (...args) => addActivity(state, ...args), saveState: () => save(state) });
      if (result.status >= 400) failure(result.status, result.value.error);
      return result.value;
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
    const fingerprintModule = await import('/evaluation-fingerprints.mjs');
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
      if (run.candidateSkill || run.profileChange?.kind === 'skill') {
        if (body.approved !== true) failure(409, 'Confirm this exact skill change.', { approvalRequired: true });
        checkPolicy('self_modify', 'high', true);
        const activate = body.action === 'activate';
        const change = run.profileChange, candidate = run.candidateSkill;
        if ((run.skillRestoreVersion ?? null) !== (restoreVersion ?? null))
          failure(409, 'The workspace was restored after this skill comparison. Review the current skill again.');
        if (activate && !profileSchema.isEvaluationSkillCandidateReady(run))
          failure(409, 'Every candidate reply must finish and pass this run’s saved checks before skill activation.');
        if (!activate && (!profileSchema.publicEvaluationSkill(candidate) || change?.kind !== 'skill' || change.status !== 'active' ||
            change.skillId !== candidate?.skillId || change.activatedRevision !== run.candidateSkillBaseRevision + 1 ||
            change.previousRevision !== (candidate?.previewDraft ? candidate.baselineRevision : run.candidateSkillBaseRevision)))
          failure(409, 'Only the active change from this skill comparison can be rolled back.');
        const schema = await agentSkillSchema();
        const skillId = candidate.skillId;
        const snapshot = evaluationSkillSnapshot(state, agent.id, skillId);
        const expected = activate ? run.skillRevisionFingerprint : change.activatedSkillFingerprint;
        // Older activated historical revisions predate fingerprints. They can
        // still be rolled back, but every new activation needs a verified run.
        const legacyRollback = !activate && !expected && !run.skillRevisionFingerprint && !candidate.previewDraft;
        if (!legacyRollback && await fingerprintModule.evaluationSkillFingerprint(snapshot.record, snapshot.generation) !== expected)
          failure(409, 'The skill changed after this evaluation. Run the comparison again.');
        const meta = { agentId: agent.id, lineageId: snapshot.record.lineageId, skillId, by: 'owner:standalone-vault', at: now() };
        const result = activate ? schema.activateEvaluationSkillRevision(state.agentSkills, {
          ...meta, candidateRevision: candidate.revision, approveDraft: candidate.previewDraft === true,
          expectedCurrentRevision: run.candidateSkillBaseRevision, why: `Owner approved evaluated skill candidate in ${run.id}.`
        }) : schema.rollbackEvaluationSkillRevision(state.agentSkills, {
          ...meta, activatedRevision: change.activatedRevision, previousRevision: change.previousRevision,
          why: `Owner rolled back evaluated skill change in ${run.id}.`
        });
        if (activate && candidate.previewDraft && result.previousRevision !== candidate.baselineRevision)
          failure(409, 'The approved skill changed after this evaluation. Run the comparison again.');
        const revised = result.skills.find(item => item.id === skillId);
        const next = activate ? { kind: 'skill', status: 'active', skillId, revision: result.activeRevision,
          previousRevision: result.previousRevision, activatedRevision: result.activeRevision, activatedAt: meta.at, rolledBackAt: '',
          activatedSkillFingerprint: await fingerprintModule.evaluationSkillFingerprint(revised, snapshot.generation) }
          : { ...change, status: 'rolled_back', rollbackRevision: result.rollbackRevision, rolledBackAt: meta.at };
        // Publish the new guidance, receipt and run together only after the
        // encrypted write. Recheck the detached comparison against the commit.
        const reviewed = JSON.stringify(run);
        const authorize = current => {
          if (generation !== authGeneration || current.localRestoreVersion !== restoreVersion ||
              JSON.stringify(current.evaluationRuns?.find(item => item.id === run.id)) !== reviewed ||
              snapshot.value !== evaluationSkillSnapshot(current, agent.id, skillId).value)
            failure(409, 'This skill or its evaluation changed before the change could be saved. Review it again.');
          if (activate && current.evaluationRuns.filter(item => item.agentId === agent.id && item.profileChange?.status === 'active').length >= profileSchema.MAX_ACTIVE_PROFILE_REVISIONS)
            failure(409, 'Roll back a previously activated revision before activating another.');
        };
        authorize(currentState());
        await vault().writeProjection(current => {
          current.agentSkills = current.agentSkills.map(item => item.id === skillId && item.agentId === agent.id &&
            item.lineageId === meta.lineageId ? revised : item);
          current.evaluationRuns.find(item => item.id === run.id).profileChange = next;
          current.evaluationRuns = profileSchema.retainEvaluationRuns(current.evaluationRuns);
          const revision = activate ? result.activeRevision : result.rollbackRevision;
          const detail = `The owner ${activate ? 'activated the tested procedure' : 'restored the previous procedure'} for ${agent.name} as skill revision ${revision}.`;
          addReceipt(current, { agentId: agent.id, action: `evaluation:skill-${body.action}:${run.id}`, capability: 'self_modify', risk: 'high', detail, source: 'evaluation' });
          addActivity(current, 'evaluation', detail);
          return current;
        }, authorize);
        return { run: publicRun({ ...run, profileChange: next }) };
      }
      checkPolicy('write_workspace', 'medium', body.approved === true);
      const previousProfile = Object.fromEntries(profileSchema.EVALUATION_PROFILE_CHANGE_FIELDS.map(field => [field, {
        exists: Object.hasOwn(agent, field), value: structuredClone(agent[field])
      }]));
      const previousUpdatedAt = agent.updatedAt;
      const previousRuns = structuredClone(state.evaluationRuns);
      const previousReceipts = structuredClone(state.receipts);
      const previousActivity = structuredClone(state.activity);
      try {
        if (body.action === 'activate') {
          const activeCount = state.evaluationRuns.filter(entry => entry.agentId === agent.id && entry.profileChange?.status === 'active').length;
          if (activeCount >= profileSchema.MAX_ACTIVE_PROFILE_REVISIONS) failure(409, `Roll back one of this agent’s ${profileSchema.MAX_ACTIVE_PROFILE_REVISIONS} active profile revisions before activating another.`);
          if (!profileSchema.isEvaluationProfileCandidateReady(run)) failure(409, 'Every candidate reply must finish and pass this run’s literal checks before activation.');
          const prepared = profileSchema.prepareEvaluationProfileActivation(run, agent, normalizeSpecialties);
          if (!prepared.ok) failure(409, prepared.error);
          const revision = Math.max(0, ...state.evaluationRuns.filter(entry => entry.agentId === agent.id && entry.profileChange?.kind !== 'skill').map(entry => Number.isSafeInteger(entry.profileChange?.revision) ? entry.profileChange.revision : 0)) + 1;
          run.profileChange = { kind: 'profile', status: 'active', revision, fields: prepared.fields, previous: prepared.previous, active: prepared.active, activatedAt: now(), rolledBackAt: '' };
          for (const field of prepared.fields) agent[field] = prepared.active[field];
          agent.updatedAt = now();
          addReceipt(state, { agentId: agent.id, action: `evaluation:profile-activate:${run.id}`, capability: 'write_workspace', risk: 'medium', detail: `Owner activated tested profile revision ${revision} for ${prepared.fields.join(', ')}. Candidate and prior profile text are stored in encrypted browser vault evaluation state; text was excluded from this receipt.`, source: 'evaluation' });
          addActivity(state, 'evaluation', `${agent.name}’s owner-approved evaluation candidate was activated as profile revision ${revision}.`);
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
        state.evaluationRuns = profileSchema.retainEvaluationRuns(state.evaluationRuns);
        await save(state);
      } catch (error) {
        for (const [field, snapshot] of Object.entries(previousProfile)) {
          if (snapshot.exists) agent[field] = snapshot.value;
          else delete agent[field];
        }
        agent.updatedAt = previousUpdatedAt;
        state.evaluationRuns = previousRuns;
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
    let skillSnapshot, skillRevisionFingerprint;
    if (Object.hasOwn(body, 'candidateSkill')) {
      if (!body.candidateSkill || typeof body.candidateSkill !== 'object' || Array.isArray(body.candidateSkill)
          || Object.keys(body.candidateSkill).some(key => !['skillId', 'revision', 'previewDraft', 'reviewFingerprint'].includes(key))
          || (Object.hasOwn(body.candidateSkill, 'previewDraft') && body.candidateSkill.previewDraft !== true)
          || (Object.hasOwn(body.candidateSkill, 'reviewFingerprint') &&
            (typeof body.candidateSkill.reviewFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(body.candidateSkill.reviewFingerprint)))
          || typeof body.candidateSkill.skillId !== 'string' || !body.candidateSkill.skillId
          || !Number.isSafeInteger(body.candidateSkill.revision) || body.candidateSkill.revision < 1) failure(400, 'Candidate skill must identify one saved skill revision.');
      if (candidateInstructions || candidateProfile) failure(400, 'Choose a candidate profile change or a candidate skill revision, not both.');
      if (body.candidateSkill.previewDraft && body.approved !== true)
        failure(409, 'Confirm testing this exact unverified draft before sending it to a model.', { approvalRequired: true });
      try {
        const schema = await agentSkillSchema();
        skillSnapshot = evaluationSkillSnapshot(state, agent.id, body.candidateSkill.skillId);
        candidateSkill = schema.resolveEvaluationSkillRevision(state.agentSkills || [], {
          agentId: agent.id, lineageId: agent.continuityLineage.id, ...body.candidateSkill
        });
        candidateSkillBaseRevision = schema.currentAgentSkill(skillSnapshot.record).revision;
        skillRevisionFingerprint = await fingerprintModule.evaluationSkillFingerprint(skillSnapshot.record, skillSnapshot.generation);
      } catch (error) { failure(409, error.message); }
      if (body.candidateSkill.reviewFingerprint && body.candidateSkill.reviewFingerprint !== skillRevisionFingerprint)
        failure(409, 'The skill changed after review. Review the latest revision before comparing.');
    }
    const requestedModels = body.modelIds ?? [body.modelId || agent.model || state.settings.model || ''];
    if (!Array.isArray(requestedModels) || !requestedModels.length || requestedModels.length > 20 || requestedModels.some(model => typeof model !== 'string' || !model.trim()) || new Set(requestedModels).size !== requestedModels.length) failure(400, 'Choose one or more unique direct API models.');
    const models = requestedModels.map(model => model.trim());
    if (new Set(models).size !== models.length) failure(400, 'Select each model only once.');
    const hasCandidate = Boolean(candidateInstructions || candidateProfile || candidateSkill);
    const callsPerCase = models.length * (hasCandidate ? 2 : 1);
    if (body.caseIds.length * callsPerCase > 20) failure(400, 'Keep each evaluation run to at most 20 model calls (cases × models × instruction variants).');
    const routes = models.map(model => {
      const route = routeForModel(state, model);
      const modelMeta = route?.provider.modelMeta?.find(item => item.id === route.model);
      return route && route.provider.kind === 'browser-cloud' && route.provider.enabled !== false && route.provider.capabilities?.includes('chat') && route.provider.modelIds?.includes(route.model) && modelMeta?.kind !== 'android-app' ? route : null;
    });
    if (routes.some(route => !route)) failure(409, 'Evaluation runs need configured direct API models. Browser-only and tool-capable CLI models are not used for evaluations.');
    const selected = structuredClone(body.caseIds.map(caseId => state.evaluationCases.find(item => item.id === caseId)));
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
      const activeSkills = schema.listAgentSkills(state.agentSkills || [], { agentId: agent.id, lineageId: skillLineageId, forGuidance: true });
      let tested = false;
      for (const item of selected) {
        const options = { agentId: agent.id, lineageId: skillLineageId, query: item.input };
        const current = context.buildAgentSkillContext(activeSkills, options);
        let included = false;
        const candidate = candidateSkill ? context.buildAgentSkillContext(activeSkills, { ...options, candidateSkill,
          onSelected: id => { if (id === candidateSkill.id) included = true; } }) : current;
        if (included && current !== candidate) tested = true;
        skillContexts.set(item.id, { current, candidate });
      }
      if (candidateSkill && !tested) failure(409, 'The selected skill is not relevant to these evaluation prompts. Choose a prompt that tests the proposed revision.');
    }
    const skillContextFingerprint = async variant => {
      const data = new TextEncoder().encode(JSON.stringify(selected.map(item => [item.id, skillContexts.get(item.id)?.[variant] || ''])));
      const digest = await crypto.subtle.digest('SHA-256', data);
      return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    };
    const describeRoute = (modelId, route) => {
      if (!route || route.provider.enabled === false || !route.provider.capabilities?.includes('chat')) return null;
      return { modelId, providerId: route.provider.id, baseUrl: route.provider.baseUrl, apiStyle: route.provider.apiStyle, remoteModel: route.model, maxInputTokens: route.provider.maxInputTokens, maxOutputTokens: route.provider.maxOutputTokens };
    };
    const modelRoutes = models.map((modelId, index) => describeRoute(modelId, routes[index]));
    const checkInput = fingerprintModule.evaluationInputGuard({ agent, settings: state.settings, cases: selected, modelRoutes });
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
      ...(candidateSkill ? { candidateSkill: profileSchema.publicEvaluationSkill({ ...candidateSkill, skillId: candidateSkill.id }),
        candidateSkillBaseRevision, skillRevisionFingerprint, skillRestoreVersion: restoreVersion ?? null } : {}),
      status: 'running', startedAt: now(), results: [] };
    const assertSkillCurrent = current => {
      if (candidateSkill && skillSnapshot.value !== evaluationSkillSnapshot(current, agent.id, candidateSkill.id).value)
        failure(409, 'The skill changed during this evaluation. Review the current revision before running again.');
    };
    const savedRun = current => {
      const saved = current.evaluationRuns?.find(item => item.id === run.id);
      if (saved?.status !== 'running' || saved.skillRevisionFingerprint !== skillRevisionFingerprint)
        failure(409, 'This evaluation changed or is no longer active.');
      return saved;
    };
    state = currentState();
    assertSkillCurrent(state);
    state.evaluationRuns ||= [];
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
            state = currentState();
            run = savedRun(state);
            const skillContext = skillContexts.get(item.id)?.[variant.id] || '';
            const promptAgent = variant.agent;
            const evaluationRoute = routeForModel(state, model);
            const dispatchGuard = current => {
              if (generation !== authGeneration || current.localRestoreVersion !== restoreVersion)
                failure(409, 'The workspace changed during this evaluation.');
              savedRun(current);
              assertSkillCurrent(current);
              checkInput(current, model, describeRoute(model, routeForModel(current, model)), item.id);
            };
            dispatchGuard(state);
            const messages = window.HexiGridBrowserChat.browserAgentMessages({
              agent: promptAgent,
              room: { id: `evaluation-${run.id}`, agentIds: item.groupChatContext === true ? [agent.id, 'evaluation-peer'] : [agent.id],
                messages: [{ role: 'user', content: item.input }] },
              settings: state.settings,
              memories: item.includeSavedMemory === true ? state.memories : [],
              runtimeBinding: window.HexiGridAgentRuntimeContext?.modelRoute(evaluationRoute, evaluationRoute?.provider),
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
              state = currentState();
              dispatchGuard(state);
              run = savedRun(state);
              const previous = run.memoryContextFingerprints?.[item.id];
              if (previous && previous !== fingerprint) failure(409, 'Saved memory changed during this evaluation. The comparison stopped; refresh the case and run again.');
              if (!run.memoryContextFingerprints) run.memoryContextFingerprints = {};
              run.memoryContextFingerprints[item.id] = fingerprint;
              run.updatedAt = now();
              await save(state);
            }
            checkUsageBudget(state);
            const result = await completeProviderWithUsage({ model, agentId: agent.id, source: 'evaluation', messages, dispatchGuard });
            state = currentState();
            const output = String(result.content || '');
            const inputTokens = Number(result.inputTokens) || providerApi().estimateTextTokens(messages.map(message => `${message.role}: ${typeof message.content === 'string' ? message.content : JSON.stringify(message.content)}`).join('\n'));
            const outputTokens = Number(result.outputTokens) || providerApi().estimateTextTokens(output);
            if (!result.usageRecorded) state.usage.push({ id: id('usage'), agentId: agent.id, model, inputTokens, outputTokens, estimated: !result.inputTokens, source: 'evaluation', createdAt: now() });
            try { dispatchGuard(state); }
            catch (error) {
              // The request finished. Keep its usage even if a newer draft
              // invalidated the reply while the provider was working.
              if (!result.usageRecorded) await save(state);
              throw error;
            }
            run = savedRun(state);
            run.results.push({ model, variant: variant.id, caseId: item.id, caseName: item.name, status: 'completed', output: output.slice(0, 12000), verification: scorer.evaluateTaskOutput(item.verificationChecks, output, now()) });
            run.updatedAt = now();
            await save(state);
          }
        }
      }
      state = currentState();
      run = savedRun(state);
      assertSkillCurrent(state);
      run.status = run.results.every(result => result.verification?.status === 'passed') ? 'passed' : 'review';
    } catch (error) {
      state = currentState();
      run = savedRun(state);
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
        if (body.providerId && !protocol.chatGPTCanReconnect(saved)) {
          failure(404, 'This saved connection cannot identify its workspace. Connect the account again and choose it in the agent profile.');
        }
        const attempt = { generation, previousId: saved?.id, previousCredentialRef: saved?.credentialRef };
        chatGPTAttempt = attempt;
        try {
          const previous = saved?.credentialRef && await (await chatGPTCredentials()).registration(saved.credentialRef).catch(() => undefined);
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
        let session;
        try {
          session = await protocol.finishChatGPTAuthorization(attempt.pending, callback, chatGPTFetch);
        } catch (error) {
          // The first code can be rejected after dynamic registration. Use the
          // issued client once, with a fresh Android listener, state and PKCE.
          const active = () => generation === authGeneration && chatGPTAttempt === attempt;
          if (!error.retryClientId || !attempt.pending.newRegistration || !active()) throw error;
          const next = await protocol.beginChatGPTAuthorization({
            ...await plugin.prepare(), retryClientId: error.retryClientId
          });
          if (!active()) throw error;
          attempt.pending = next.pending;
          await plugin.open({ url: next.url });
          callback = undefined;
          return { retry: true, url: next.url, id: next.pending.state, expiresAt: next.pending.expiresAt };
        }
        if (generation !== authGeneration || chatGPTAttempt !== attempt) failure(409, 'ChatGPT sign-in was cancelled or the workspace changed.');
        const sessions = await chatGPTCredentials();
        const candidates = requireUnlocked().providers.filter(item => !attempt.previousId || item.id === attempt.previousId);
        const { registrationId, matches: savedMatches } = await protocol.chatGPTRegistrationMatches(candidates, session,
          async item => item.credentialRef && sessions.registration(item.credentialRef));
        const matchedRefs = new Map([...savedMatches].map(item => [item.id, item.credentialRef]));
        if (attempt.previousId && attempt.pending.previous) matchedRefs.set(attempt.previousId, attempt.previousCredentialRef);
        const matchConnection = current => {
          const target = current.providers.find(item => item.id === attempt.previousId);
          if (target && target.credentialRef !== attempt.previousCredentialRef) failure(409, 'The ChatGPT connection changed while signing in. Start again.');
          const matches = new Set(current.providers.filter(item => matchedRefs.has(item.id) && matchedRefs.get(item.id) === item.credentialRef));
          return protocol.chatGPTConnectionForAuthorization(current.providers, session, attempt.previousId, matches);
        };
        const previous = matchConnection(requireUnlocked());
        const previousCredentialRef = previous?.credentialRef;
        const connection = await protocol.authorizedChatGPTConnection(
          previous?.id || session.workspaceRef || registrationId || id('provider'), session, now(), chatGPTFetch, previous);
        if (generation !== authGeneration || chatGPTAttempt !== attempt) failure(409, 'ChatGPT sign-in was cancelled or the workspace changed.');
        const assertActive = current => {
          if (generation !== authGeneration || chatGPTAttempt !== attempt) failure(409, 'ChatGPT sign-in was cancelled or the workspace changed.');
          const active = matchConnection(current);
          if (active?.id !== previous?.id || active?.credentialRef !== previousCredentialRef) {
            failure(409, 'The ChatGPT connection changed while signing in. Start again.');
          }
          return active;
        };
        assertActive(requireUnlocked());
        if (chatGPTUpdates.has(connection.id)) failure(409, 'Wait for the account update, then sign in again.');
        updatingId = connection.id;
        chatGPTUpdates.add(updatingId);
        const credentialRef = previousCredentialRef || `provider-chatgpt-${crypto.randomUUID()}`;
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
        return { provider: publicProvider(provider), reconnected: Boolean(previous) };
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
      const capabilities = Array.isArray(body.capabilities) ? body.capabilities.filter((item) => ['chat', 'image', 'speech'].includes(item)) : ['chat'];
      let records = [];
      if (clean(body.models)) records = clean(body.models).split(/[\n,]/).map((model) => ({ id: model.trim(), label: model.trim(), pricing: null })).filter((model) => model.id).slice(0, 300);
      else records = (await providerApi().discover({ ...config, capabilities }, secret)).models;
      const provider = { ...config, id: id('provider'), kind: 'browser-cloud', enabled: true, capabilities, secret, modelIds: records.map((item) => item.id), modelMeta: records,
        ...(!clean(body.models) && window.HexiGridCreationRoutes?.isOpenCodeApi(config) && { modelKinds: window.HexiGridCreationRoutes.catalogKinds(records) }), createdAt: now(), lastCheckedAt: now(), lastError: '' };
      state.providers.push(provider);
      const chatModel = provider.capabilities.includes('chat') && provider.modelIds.find(model =>
        !window.HexiGridCreationRoutes?.mediaOnly(provider, model));
      if (!state.settings.model && chatModel && !window.HexiGridCreationRoutes?.isOpenCodeApi(provider)) state.settings.model = `provider:${provider.id}:${chatModel}`;
      addReceipt(state, { action: `provider:${provider.id}:connect`, capability: 'network_read', risk: 'medium', detail: `${provider.name} connected directly from this device and reported ${provider.modelIds.length} models.` });
      addActivity(state, 'connection', `${provider.name} connected directly from this device.`);
      await save(state);
      return { provider: publicProvider(provider), directBrowser: true };
    }
    const match = pathname.match(/^\/api\/providers\/([a-zA-Z0-9-]+)(?:\/(test|key|limits|remove|plan))?$/);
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
    if (method === 'PATCH' && match[2] === 'plan') {
      if (provider.apiStyle !== 'chatgpt-plan') failure(409, 'Choose a ChatGPT connection.');
      const plan = bodyOf(options)?.plan;
      if (typeof plan !== 'string' || (plan !== '' && !Object.hasOwn(window.HexiGridModelCostPolicy.chatGPTPlanLabels, plan))) {
        failure(400, 'Choose an account plan from the list.');
      }
      provider.chatGPTPlanLabel = plan;
      await save(state);
      return { provider: publicProvider(provider) };
    }
    if (method === 'DELETE' && match[2] === 'remove' && provider.apiStyle === 'chatgpt-plan') {
      if (chatGPTUpdates.has(provider.id)) failure(409, 'Wait for the account update, then remove it.');
      const generation = authGeneration;
      const assertCurrent = current => {
        const saved = current.providers.find(item => item.id === provider.id && item.apiStyle === provider.apiStyle);
        if (generation !== authGeneration || !saved || saved.credentialRef !== provider.credentialRef) failure(409, 'The account changed before removal.');
      };
      chatGPTUpdates.add(provider.id);
      try {
        let defaultModel;
        const commit = () => vault().writeProjection(current => {
          assertCurrent(current);
          current.providers = current.providers.filter(item => item.id !== provider.id);
          if (current.settings.model?.startsWith(`provider:${provider.id}:`)) current.settings.model = '';
          defaultModel = current.settings.model;
          addReceipt(current, { action: `provider:${provider.id}:remove`, capability: 'manage_sessions',
            risk: 'medium', detail: 'ChatGPT connection removed. Agent profiles and chats were kept.' });
          return current;
        }, assertCurrent);
        if (provider.credentialRef) await (await chatGPTCredentials()).forget(provider.credentialRef, commit);
        else await commit();
        return { ok: true, defaultModel };
      } finally { chatGPTUpdates.delete(provider.id); }
    }
    if (method === 'DELETE' && !match[2]) {
      const prefix = `provider:${provider.id}:`;
      const oauth = usesAccountSignIn(provider.apiStyle);
      if (!oauth && (state.settings.model.startsWith(prefix) || state.agents.some((agent) => agent.model?.startsWith(prefix)))) failure(409, 'Choose another model for agents and the default before removing this provider.');
      if (oauth) {
        const chatGPT = provider.apiStyle === 'chatgpt-plan';
        if (chatGPT && chatGPTUpdates.has(provider.id)) failure(409, 'Wait for the account update, then disconnect.');
        if (provider.requiresLocalApproval === true && provider.enabled === false && !provider.credentialRef && !provider.secret) {
          return { ok: true, provider: publicProvider(provider) };
        }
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
    if (!window.HexiGridGoogle?.native && !temporaryGoogleWorkspace && browserGoogleScope === undefined) {
      const saved = !window.hexigridGuest && window.HexiGridPreferences?.getItem?.('hexigrid-browser-workspace');
      browserGoogleScope = /^[a-f0-9]{64}$/.test(saved || '') ? saved : '';
    }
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
    // Capture restore options before yielding. Only use this in-process
    // handoff for the native Google flow. All import checks below still run.
    const workspaceImport = method === 'POST' && pathname === '/api/backup/import' &&
      window.HexiGridGoogle?.native && options.workspaceImport?.googleWorkspace === true
      ? { ...options.workspaceImport, envelope: { ...options.workspaceImport.envelope } } : null;
    // Match the JSON transport's snapshot semantics without serializing tens
    // of MiB of immutable base64 into one temporary string and parsing it back.
    let workspaceChanges;
    if (method === 'PUT' && pathname === '/api/workspace-sync/records' && window.HexiGridGoogle?.native &&
        options.workspaceChanges && !options.body) {
      const { mediaData, ...payload } = options.workspaceChanges;
      const files = { ...mediaData };
      if (Object.values(files).some(value => typeof value !== 'string')) failure(400, 'Invalid workspace media.');
      workspaceChanges = { ...JSON.parse(JSON.stringify(payload)), mediaData: files };
    }

    if (pathname === '/api/system/identity') return { product: 'hexigrid', version: window.HexiGridAppVersion || null, instanceId: 'standalone-browser', scheme: location.protocol.replace(':', ''), developmentFreshStart: false, standaloneBrowser: true };
    if (pathname === '/api/auth/status' && method === 'GET') return workspaceAuthStatus();
    if (pathname === '/api/auth/workspace' && method === 'POST') {
      const google = window.HexiGridGoogle;
      const prefs = window.HexiGridPreferences;
      const body = bodyOf(options);
      const local = body?.local === true;
      const temporary = !local && body?.temporary === true;
      if (!prefs || !google || (window.hexigridGuest && !temporary) ||
          (!google.native && !local && !temporary && body?.personal !== true)) {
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
      if (body?.resume && (!scope || scope !== androidWorkspaceScope() || prefs.getItem('hexigrid-signed-out') === 'yes')) {
        failure(401, 'Sign in with the Google account used on this device.');
      }
      if (!local && google.current()?.uid !== uid) failure(401, 'The Google account changed. Sign in again.');
      invalidateWorkspaceSession();
      closeTemporaryWorkspace();
      if (!google.native) {
        browserGoogleScope = scope;
        if (local) prefs.setItem('hexigrid-browser-workspace', '');
        return workspaceAuthStatus();
      }
      prefs.setItem(androidWorkspacePreference, scope);
      if (scope && body?.personal === true) {
        const generation = authGeneration;
        const current = () => generation === authGeneration && google.current()?.uid === uid && androidWorkspaceScope() === scope;
        pinOperation = true;
        try {
          // A personal resume has already checked this exact workspace. Switching
          // accounts still needs a fresh read of the destination vault.
          const saved = body.resume === true && status.googleWorkspace && !status.temporary ? status : await workspaceAuthStatus();
          if (!current()) failure(401, 'The Google account changed. Sign in again.');
          if (saved.lockPin) return saved;
          const key = await google.workspaceKey('', !saved.configured, true);
          if (!current()) failure(401, 'The Google account changed. Sign in again.');
          if (saved.configured) await vault().unlock(key, { snapshot: false });
          else await vault().setup(key, initialState());
          if (!current()) {
            vault().lock();
            failure(401, 'The Google account changed. Sign in again.');
          }
          googleWorkspaceOwner = uid;
        } finally { pinOperation = false; }
      }
      return workspaceAuthStatus();
    }
    if (browserGoogleScope && !temporaryGoogleWorkspace && method === 'POST' &&
        ['/api/auth/setup', '/api/auth/login'].includes(pathname)) {
      const google = window.HexiGridGoogle;
      const uid = google?.current()?.uid;
      const scope = browserGoogleScope;
      const generation = authGeneration;
      if (!uid || await hashText(uid) !== scope || google.current()?.uid !== uid || generation !== authGeneration) {
        failure(401, 'Continue with Google again to unlock this workspace.');
      }
      if (pinOperation || closingWorkspace) failure(409, 'Wait for the current sign-in to finish.');
      pinOperation = true;
      try {
        await vault().selectWorkspace(scope);
        const password = String(bodyOf(options).password || '');
        if (pathname === '/api/auth/setup') await vault().setup(password, initialState());
        else await vault().unlock(password, { snapshot: false });
        if (generation !== authGeneration || google.current()?.uid !== uid || scope !== browserGoogleScope) {
          vault().lock();
          failure(401, 'The Google account changed. Sign in again.');
        }
        googleWorkspaceOwner = uid;
        window.HexiGridPreferences.setItem('hexigrid-browser-workspace', scope);
        return { ok: true };
      } finally { pinOperation = false; }
    }
    if (pathname === '/api/auth/setup' && method === 'POST') {
      if (androidWorkspaceScope()) failure(423, 'Set up the Google workspace with a PIN.');
      const password = String(bodyOf(options).password || '');
      await vault().setup(password, initialState());
      return { ok: true, auth: { configured: true, authenticated: true, provider: 'browser-passcode' }, recoveryNotice: 'There is no recovery backdoor. Keep this passcode safe.' };
    }
    if (pathname === '/api/auth/login' && method === 'POST') {
      if (androidWorkspaceScope() || (await vault().status()).pinProtected) failure(423, 'Unlock HexiGrid with your PIN.');
      await vault().unlock(String(bodyOf(options).password || ''), { snapshot: false });
      return { ok: true, auth: { configured: true, authenticated: true, provider: 'browser-passcode' } };
    }
    if (pathname === '/api/auth/passcode' && method === 'PUT') {
      const { current, password } = bodyOf(options);
      const generation = authGeneration;
      const guard = () => {
        requireUnlocked('session');
        if (generation !== authGeneration || temporaryGoogleWorkspace || (window.HexiGridGoogle?.native && androidWorkspaceScope()))
          failure(403, 'Open a local passcode workspace to change its passcode.');
      };
      guard();
      await vault().changePasscode(current, password, guard);
      return { ok:true };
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
        else await vault().unlock(key, { snapshot: false });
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

    // A map can request many conflict histories. Scope those reads to the
    // same agent as the list instead of cloning all rooms and files per fact.
    const recordRead = method === 'GET' && window.HexiGridAndroidOwnerMemory && vault().readAgentRecords
      && (pathname.match(/^\/api\/agents\/([a-zA-Z0-9_-]+)\/(memory-facts|skills|memories)$/)
        || pathname.match(/^\/api\/agents\/([a-zA-Z0-9_-]+)\/(memory-facts)\/memory-[0-9a-fA-F-]{36}$/));
    if (recordRead) {
      const generation = authGeneration;
      const records = requireUnlocked(recordRead);
      const result = await window.HexiGridAndroidOwnerMemory.request({ url, method, options, state:records });
      if (generation !== authGeneration || (googleWorkspaceOwner && window.HexiGridGoogle?.current()?.uid !== googleWorkspaceOwner)) {
        failure(401, 'The workspace changed. Reopen it to continue.', { authRequired:true });
      }
      if (result !== null) return result;
    }
    if (method === 'GET' && pathname === '/api/agent-links') {
      const session = requireUnlocked('session');
      const phoneLink = await androidAgentLink();
      if (!phoneLink) failure(409, 'This action needs a HexiGrid host and is unavailable in standalone browser mode.', { platformUnavailable:true, standaloneBrowser:true });
      // Listing reads the native Link host only. Never attach a writable
      // workspace to a periodic status request.
      const result = await phoneLink.request(pathname, method, { ...options, messages: url.searchParams.get('messages') !== '0' }, session);
      if (stateSessions.get(session) !== authGeneration || requireUnlocked('session').localRestoreVersion !== session.localRestoreVersion) {
        failure(401, 'The workspace changed. Reopen it to continue.', { authRequired:true });
      }
      return result;
    }
    const profileRoute = pathname === '/api/agent-profile-sync' || pathname === '/api/agent-profile-sync/key';
    const sessionOnly = profileRoute || (method === 'GET' && ['/api/network', '/api/agent-interface', '/api/media/linked'].includes(pathname)) ||
      (method === 'POST' && pathname === '/api/workspace-sync/media');
    const view = method === 'GET' ? getViews.get(pathname)
      : method === 'PUT' && pathname === '/api/workspace-sync/records' ? 'syncWrite'
      : method === 'PUT' && pathname === '/api/workspace-sync' ? 'syncCheckpoint'
      : method === 'POST' && ['/api/backup/import', '/api/backup/rollback'].includes(pathname) ? 'restore'
      : undefined;
    // Take a fresh snapshot after a pending sync, never replay an external action.
    const waitForChatSave = async () => {
      const generation = authGeneration;
      const version = requireUnlocked('session').localRestoreVersion;
      let pending;
      while ((pending = vault().pendingProjection?.())) {
        await pending;
        options.signal?.throwIfAborted();
        if (generation !== authGeneration || version !== requireUnlocked('session').localRestoreVersion) {
          failure(409, 'The workspace changed before saving.');
        }
      }
    };
    if (method !== 'GET' && pathname.startsWith('/api/rooms/') && vault().pendingProjection?.()) await waitForChatSave();
    if (pathname.startsWith('/api/destinations/')) {
      const generation = authGeneration;
      const check = () => {
        if (generation !== authGeneration) failure(409, 'The workspace closed.');
        return requireUnlocked(true, 'destinations');
      };
      check();
      const { createAgentDestinations } = await import('/agent-destinations.mjs');
      check();
      destinations ??= createAgentDestinations({
        read:check, readRoom:roomId => requireUnlocked(true,'rooms').rooms.find(room => room.id === roomId),
        keys:deviceProviderKeys(), socket:window.WebSocket, receipt:addReceipt,
        modelAvailable(model) {
          try { return Boolean(selectedChatProvider(requireUnlocked(true,'models'),model)); }
          catch { return false; }
        },
        complete:async options => (await completeDeviceTask({ ...options, source:'discord' })).content,
        write:change => vault().writeProjection(current => {
          change(current);
          return current;
        }, check, undefined, { queueIfBusy:true, previousView:'destinations' })
      });
      const action = pathname.slice('/api/destinations/'.length);
      if (method !== (action === 'list' ? 'GET' : 'POST')) failure(405, 'Unsupported connection request.');
      try { return await destinations.request(action,method === 'GET' ? {} : bodyOf(options),check); }
      catch (cause) {
        const { DestinationError } = await import('/destination-http.mjs');
        if (cause instanceof DestinationError) failure(cause.status === 401 ? 403 : cause.status,cause.message);
        failure(409,'Could not save this connection. Check your device key storage and try again.');
      }
    }
    if (pathname === '/api/mcp' || pathname.startsWith('/api/mcp/')) {
      const generation = authGeneration;
      const check = () => {
        if (generation !== authGeneration) failure(409, 'The workspace closed.');
        return requireUnlocked(true, 'mcp');
      };
      check();
      const { createDeviceMcp } = await import('/device-mcp.mjs');
      check();
      mcpSession ??= createDeviceMcp({
        keys:deviceProviderKeys(), failure, id, now, read:check, receipt:addReceipt, activity:addActivity,
        write: change => vault().writeProjection(current => {
          change(current);
          return current;
        }, check, undefined, { queueIfBusy:true, previousView:'mcp' })
      });
      return mcpSession.request(pathname, method, method === 'GET' ? {} : bodyOf(options));
    }
    let state = requireUnlocked(sessionOnly ? 'session' : undefined, view);
    if (pathname === '/api/agent-profile-sync/key' && ['GET', 'PUT'].includes(method)) {
      const google = window.HexiGridGoogle;
      const subject = google?.current()?.uid;
      if (!subject || options.headers?.['x-hexigrid-agent-sync-subject'] !== subject) {
        failure(403, 'Unlock the linked Google workspace on this device to access its sync password.');
      }
      const { accessAgentProfileSyncKey } = await import('/agent-profile-sync.mjs');
      const currentWorkspace = () => {
        if (google.current()?.uid !== subject) failure(403, 'The Google account changed.');
        return requireUnlocked('profiles');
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
      if (method === 'GET') return readAgentProfileSync(requireUnlocked('profiles'), subject, managed);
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
        const savedProfiles = requireUnlocked('profiles');
        return disable ? { enabled: false, version: savedProfiles[field]?.version ?? null, checkpoint: null } : readAgentProfileSync(savedProfiles, subject, managed);
      } catch (error) {
        const status = error.status || (error.code?.startsWith('AGENT_PROFILE_SYNC_') ? 409 : 400);
        failure(status, error.message, { code: error.code, approvalRequired: error.code === 'AGENT_PROFILE_SYNC_APPROVAL_REQUIRED' });
      }
    }
    if (deviceProviderKeys() && ((readOnlyViews.has(state) && state.needsProviderMigration) || state.providers?.some(provider => provider.secret))) {
      providerMigration ||= save(readOnlyViews.has(state) ? requireUnlocked() : state).finally(() => { providerMigration = null; });
      await providerMigration;
      state = requireUnlocked(undefined, view);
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
      assertCurrentChatContext(state, agent, room, requireUnlocked());
      return { memoryContext, relevanceQuery: parent.content, skillText: memoryContext.skillText };
    }
    if (method === 'GET' && pathname === '/api/media/linked') {
      const { restoredLinkedAgentMedia } = await import('/workspace-agent-files.mjs');
      const current = requireUnlocked(undefined, 'linked');
      if (stateSessions.get(state) !== authGeneration || current.localRestoreVersion !== state.localRestoreVersion) {
        failure(403, 'The workspace changed.');
      }
      const agent = current.agents.find(item => item.id === url.searchParams.get('agentId'));
      if (!agent) failure(404, 'Agent profile not found.');
      return { items: restoredLinkedAgentMedia(current).filter(item =>
        item.agentId === agent.id && item.lineageId === activeLineage(agent)) };
    }
    if (pathname.startsWith('/api/dimensions/')) {
      const { standaloneDimensions } = await import('/standalone-dimensions.mjs');
      const result = await standaloneDimensions(state, url, method, () => vault().readDesktopFacts(state));
      if (stateSessions.get(state) !== authGeneration || requireUnlocked('session').localRestoreVersion !== state.localRestoreVersion) {
        failure(403, 'The workspace changed while loading this Dimension.');
      }
      return result;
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
      if (method === 'POST' && pathname.startsWith('/api/memory-proposals/') && result?.status === 'approved') {
        // A standalone vault has no desktop event stream to refresh the list.
        window.dispatchEvent?.(new Event('hexigrid:memory-changed'));
      }
      if (result !== null) return result;
    }
    if (pathname === '/api/tasks' || pathname.startsWith('/api/tasks/') || (pathname === '/api/approvals' && method === 'GET')) {
      const workspace = await taskWorkspace();
      if (stateSessions.get(state) !== authGeneration) failure(409, 'The workspace changed. Reopen Tasks.');
      return workspace.request(pathname, method, method === 'GET' ? {} : bodyOf(options), state);
    }
    const evaluationResult = await handleEvaluations(pathname, method, options, state);
    if (evaluationResult !== null) return evaluationResult;
    if (pathname.startsWith('/api/workspace/')) {
      if (pathname === '/api/workspace/search' && method === 'POST') return handleWorkspaceDocument(url, method, options, state);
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
      const result = await window.HexiGridAndroidWorkspace?.request(url, options);
      if (result != null) return result;
    }
    if (pathname === '/api/agent-interface') return {
      product: 'HexiGrid', schemaVersion: '1.0', appVersion: globalThis.window?.HexiGridAppVersion || null, interface: 'agent-workspace',
      presentation: { human: '/', agent: '/agent-interface.html', machine: '/api/agent-interface' },
      security: { authenticationRequired: true, csrfRequiredForBrowserMutations: false, secretsAcceptedInChat: false, permissionBypassAvailable: false, rule: 'The agent interface has no access that the human interface does not have.' },
      operatingRules: ['Read the current snapshot before acting.', 'Never request, display, log, or place secrets in a prompt.', 'Tell the human to enter credentials only in the visible AI connections screen.', 'Do not claim success without a successful response and receipt.', 'Do not change policy to bypass a denial.', 'Stop for sign-in, consent, payment, identity selection, permissions, or approval.'],
      resources: { snapshot: { method: 'GET', path: '/api/bootstrap' }, agents: { method: 'GET', path: '/api/agents' }, models: { method: 'GET', path: '/api/models' }, usageBudget: { method: 'GET', path: '/api/usage/budget', response: '{budget,enforcement}' } },
      actions: { updateSettings: { method: 'PATCH', path: '/api/settings' }, createAgent: { method: 'POST', path: '/api/agents', required: ['name'] }, updateAgent: { method: 'PATCH', path: '/api/agents/{agentId}' }, createRoom: { method: 'POST', path: '/api/rooms', required: ['name'] }, updateRoom: { method: 'PATCH', path: '/api/rooms/{roomId}' }, sendRoomMessage: { method: 'POST', path: '/api/rooms/{roomId}/messages', required: ['content'] }, testProvider: { method: 'POST', path: '/api/providers/{providerId}/test' }, updateProviderLimits: { method: 'PATCH', path: '/api/providers/{providerId}/limits', ownerOnly: true, contentType: 'application/json', required: [], optional: ['maxInputTokens', 'maxOutputTokens'], bodySchema: { type: 'object', minProperties: 1, additionalProperties: false, properties: { maxInputTokens: { type: ['integer', 'null'], minimum: 1, maximum: 1000000 }, maxOutputTokens: { type: ['integer', 'null'], minimum: 1, maximum: 32768 } } }, response: '{provider,receipt}', note: 'Unlocked browser-vault owner only. Partial updates preserve omitted fields; null clears a field. Empty bodies, unknown fields and unsupported on-device providers are rejected. Does not change credentials, URL, models, enabled state or policy/grants.' } },
      platform: { standaloneBrowser: true, unavailableActionsMustReturn: { status: 409, field: 'platformUnavailable' } }
    };
    if (pathname === '/api/bootstrap') {
      const snapshot = await publicState(state);
      if (stateSessions.get(state) === authGeneration && state.tasks?.length) deviceTasks.arm(state);
      snapshot.agentLinks = [];
      if (window.HexiGridAndroidProviderHttp && !temporaryGoogleWorkspace && state.agents.length) {
        // A slow or unavailable Keystore must not block offline access. The
        // regular Link watcher will reconcile late results and live changes.
        let timer;
        try {
          snapshot.agentLinks = await Promise.race([
            androidAgentLink().then(phone => phone?.connectionSummaries?.(state)),
            new Promise(resolve => { timer = setTimeout(() => resolve([]), 800); })
          ]) || [];
        } catch { /* The independent Link panel reports vault failures. */ }
        finally { clearTimeout(timer); }
        if (stateSessions.get(state) !== authGeneration || requireUnlocked('session').localRestoreVersion !== state.localRestoreVersion) {
          failure(401, 'The workspace changed. Reopen it to continue.', { authRequired:true });
        }
      }
      return snapshot;
    }
    if (pathname === '/api/agent-action-records' && method === 'GET') return { receipts: state.receipts || [] };
    if (pathname === '/api/usage/budget' && method === 'GET') return { budget: providerApi().usageBudgetFeedback(state.settings.tokenBudget7d, state.usage), enforcement: 'reserved-direct-browser-and-webllm; unmetered-media-routes-fail-closed' };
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
    const readPhoneWorkspace = () => {
      if (stateSessions.get(state) !== authGeneration) failure(409, 'The workspace changed.');
      return requireUnlocked();
    };
    if (pathname === '/api/chat-email' && window.HexiGridAndroidProviderHttp) {
      const link = await androidAgentLink();
      if (!link) return { available:false, phone:true };
      return link.sender(method === 'GET' ? {} : bodyOf(options), state, readPhoneWorkspace);
    }
    const phoneStop = method === 'POST' && /^\/api\/rooms\/([^/]+)\/stop$/.exec(pathname);
    const phoneStopBody = phoneStop && bodyOf(options);
    const localReplyStop = phoneStop && (phoneStopBody.onOtherDevice === true || roomTurns.has(phoneStop[1]) || state.rooms.some(room => room.id === phoneStop[1] &&
      room.replyChain?.runner === 'standalone-cloud' && room.replyChain.requestId === phoneStopBody.requestId));
    if (!localReplyStop && (pathname === '/api/agent-links' || /^\/api\/agent-links\//.test(pathname) || /^\/api\/rooms\/[^/]+\/(?:turns|stop)$/.test(pathname))) {
      const phoneLink = await androidAgentLink();
      if (phoneLink) {
        const result = await phoneLink.request(pathname, method, options, state, (current = state) => save(current), readPhoneWorkspace, addReceipt, saveChatOriginals);
        if (result !== null) return result;
      }
    }
    if (pathname === '/api/agents' && method === 'GET') return { agents: state.agents };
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
      const models = state.providers.map(publicProvider).flatMap((provider) => (provider.modelMeta || provider.modelIds.map((modelId) => ({ id: modelId, label: modelId }))).filter(model => !window.HexiGridCreationRoutes?.mediaOnly(provider,model.id)).map((model) => ({
        id: `provider:${provider.id}:${model.id}`,
        label: model.label || model.id,
        provider: provider.name,
        providerId: provider.id,
        local: Boolean(provider.local),
        browser: provider.kind === 'browser-webllm',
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
      if (models.some(retiredAppModel)) failure(400, retiredAppMessage);
      const safeModels = models.slice(0, 100).map(item => {
        const modelId = clean(typeof item === 'string' ? item : item?.id || item?.model_id);
        if (!modelId) failure(400, 'Choose an on-device model.');
        return typeof item === 'string' ? { id: modelId } : { ...item, id: modelId };
      });
      const provider = { id: id('provider'), name: clean(body.name, 'This device'), kind: 'browser-webllm', deviceId: clean(body.deviceId), baseUrl: 'browser://webllm', apiStyle: 'browser-webllm', local: true, browser: true, enabled: true, capabilities: ['chat'], modelIds: safeModels.map((item) => item.id), modelMeta: safeModels, createdAt: now(), lastError: '' };
      state.providers.push(provider); if (!state.settings.model) state.settings.model = `provider:${provider.id}:${provider.modelIds[0]}`;
      addReceipt(state, { action: `provider:${provider.id}:connect`, capability: 'conversation', detail: `${provider.name} was added without an API key.`, source: 'browser-webllm' }); await save(state);
      return { provider: publicProvider(provider) };
    }

    if (pathname === '/api/settings' && method === 'PATCH') {
      const patch = bodyOf(options);
      if (['subagents', 'codexRelay', 'wakeWord', 'desktopBridge'].some(key => Object.hasOwn(patch, key))) {
        failure(409, 'Change these computer settings in the HexiGrid desktop app.', { platformUnavailable: true, standaloneBrowser: true });
      }
      if (Object.hasOwn(patch, 'taskQuietHours')) {
        const tasks = await taskWorkspace();
        try { patch.subagents = { ...state.settings.subagents, quietHours:tasks.quietHours(patch.taskQuietHours) }; }
        catch (error) { failure(400, error.message); }
        delete patch.taskQuietHours;
      }
      if (Object.hasOwn(patch, 'assistantModel') && patch.assistantModel !== state.settings.assistantModel) selectedChatProvider(state, patch.assistantModel);
      if (Object.hasOwn(patch, 'approvalPolicy') && !approvalProfiles.some(p => p.id === patch.approvalPolicy)) failure(400, 'Choose a workspace access level.');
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
        communicationGuide: patch.communicationGuide ? { ...state.settings.communicationGuide, ...patch.communicationGuide } : state.settings.communicationGuide };
      await save(state);
      if (patch.subagents) deviceTasks?.arm(state);
      return { settings: (await publicState(state)).settings };
    }
    if (pathname === '/api/models/refresh' && method === 'POST') {
      const errors = [];
      for (const provider of state.providers.filter((item) => item.kind === 'browser-cloud' && item.enabled !== false)) {
        try { applyBrowserProviderCatalog(provider, await discoverBrowserProvider(provider)); }
        catch (error) { provider.lastError = error.message; errors.push(`${provider.name}: ${error.message}`); }
      }
      await save(state);
      const models = state.providers.map(publicProvider).flatMap((provider) => provider.modelIds.filter(id => !window.HexiGridCreationRoutes?.mediaOnly(provider,id)).map((modelId) => ({ id: `provider:${provider.id}:${modelId}`, label: provider.modelMeta?.find((item) => item.id === modelId)?.label || modelId, provider: provider.name, providerId: provider.id, local: Boolean(provider.local) })));
      return { models, selected: state.settings.model, policy: state.settings.modelPolicy, error: errors.join(' ') };
    }
    if (pathname === '/api/usage/browser' && method === 'POST') {
      const body = bodyOf(options);
      if (routeForModel(state, body.model)?.provider.kind !== 'browser-webllm') failure(400, 'Choose a model that runs on this device.');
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

    function checkStandaloneActivity(body) {
      if (['autonomy', 'autonomyEnabled', 'autonomyMetered', 'autonomyWakeEmail'].some(key => Object.hasOwn(body, key))) {
        failure(409, 'Manage autonomous activity in the HexiGrid desktop app.', { platformUnavailable: true, standaloneBrowser: true });
      }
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
      checkStandaloneActivity(body);
      if (body.approvalPolicy !== undefined && body.approvalPolicy !== '' && !approvalProfiles.some(p => p.id === body.approvalPolicy)) failure(400, 'Choose an agent access level.');
      const voice = body.voiceProfile && typeof body.voiceProfile === 'object' ? body.voiceProfile : {};
      const agent = { id: id('agent'), name, accountLabel: clean(body.accountLabel, 'Standalone browser'), avatar: clean(body.avatar, name[0]?.toUpperCase() || 'A'), avatarImage: clean(body.avatarImage), color: clean(body.color, '#8d7dff'), status: 'local_ready', transport: 'browser', harness: '', ilandsAgentId: '', externalEmail: cleanEmail(body.externalEmail), runnerHome: '', workspacePath: '', personality: clean(body.personality), specialties: normalizeSpecialties(body.specialties ?? []), instructions: clean(body.instructions), rules: clean(body.rules), model: clean(body.model, state.settings.model), useGlobalCommunication: body.useGlobalCommunication !== false, voiceProfile: standaloneVoiceProfile(voice), tags: Array.isArray(body.tags) ? body.tags.slice(0, 12) : [], createdAt: now(), updatedAt: now() };
      agent.useMemories = body.useMemories !== false;
      if (body.learnFromConversations !== undefined && typeof body.learnFromConversations !== 'boolean') failure(400, 'learnFromConversations must be true or false.');
      agent.learnFromConversations = body.learnFromConversations ?? false;
      if (body.approvalPolicy) agent.approvalPolicy = body.approvalPolicy;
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
      const agent = { ...source, approvalPolicy: '', id: agentId, continuityLineage, name: `${source.name} copy`, externalEmail: '', createdAt, updatedAt: createdAt };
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
    const continuation = pathname.match(/^\/api\/agents\/([^/]+)\/continue-independently$/);
    if (continuation && method === 'POST') return continueDetachedProfile(state, decodeURIComponent(continuation[1]), bodyOf(options));
    const agentMatch = pathname.match(/^\/api\/agents\/([^/]+)$/);
    if (agentMatch) {
      const agent = state.agents.find((item) => item.id === agentMatch[1]); if (!agent) failure(404, 'Agent not found.');
      if (method === 'PATCH') {
        const patch = bodyOf(options);
        checkStandaloneActivity(patch);
        if (Object.hasOwn(patch, 'continuityLineage') || Object.hasOwn(patch, 'memoryLineageId')) failure(400, 'Memory history cannot be assigned through a profile edit.');
        if (patch.learnFromConversations !== undefined && typeof patch.learnFromConversations !== 'boolean') failure(400, 'learnFromConversations must be true or false.');
        if (patch.approvalPolicy !== undefined && patch.approvalPolicy !== '' && !approvalProfiles.some(p => p.id === patch.approvalPolicy)) failure(400,'Choose an agent access level.');
        if (patch.expectedApprovalPolicy !== undefined && patch.expectedApprovalPolicy !== (agent.approvalPolicy || '')) failure(409,'Agent access changed. Reopen the profile.');
        delete patch.expectedApprovalPolicy;
        const requestedEffort = patch.modelReasoningEffort;
        if (typeof patch.model === 'string' && patch.model !== agent.model && patch.model.startsWith('provider:')) {
          selectedChatProvider(state, patch.model);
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
        if (window.HexiGridAndroidProviderHttp && (patch.ilandsChatEmail !== undefined || patch.ilandsChatEmailSender !== undefined ||
            (agent.ilandsChatEmail && patch.externalEmail !== undefined && patch.externalEmail !== agent.externalEmail))) {
          if (patch.ilandsChatEmail === true) {
            const phone = await androidAgentLink();
            const sender = await phone?.sender({}, state, readPhoneWorkspace);
            if (!sender?.email || sender.email !== patch.ilandsChatEmailSender ||
                !phone.validInbox(patch.externalEmail ?? agent.externalEmail) ||
                !(await phone.connections()).some(link => phone.ilandLink(link, agent.id)))
              failure(409, 'Connect Gmail and confirm the inbox for this paired iLander.');
          } else {
            patch.ilandsChatEmail = false;
            patch.ilandsChatEmailSender = '';
          }
        }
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
      const generation = authGeneration;
      await vault().writeProjection(current => {
        if (room.agentIds.some(agentId => !current.agents.some(agent => agent.id === agentId))) {
          failure(409, 'A selected agent is no longer available.');
        }
        current.rooms.push(room);
        return current;
      }, current => {
        if (generation !== authGeneration || current.localRestoreVersion !== state.localRestoreVersion ||
            (googleWorkspaceOwner && window.HexiGridGoogle?.current()?.uid !== googleWorkspaceOwner)) {
          failure(409, 'The workspace changed before the chat could be created.');
        }
      }, undefined, { queueIfBusy: true });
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
        else modes.setChatApprovalPolicy(room, body?.approvalPolicy, body?.expectedApprovalPolicy, current.settings.approvalPolicy, body?.expectedOverride);
        current.chatModeRevision = crypto.randomUUID();
        value = room[field];
        return current;
      });
      return { [field]: value ?? '' };
    }
    const reactionMatch = /^\/api\/rooms\/([^/]+)\/messages\/([^/]+)\/reactions$/.exec(pathname);
    if (reactionMatch && method === 'PUT') {
      const body = bodyOf(options);
      const tools = window.HexiGridChatReactions;
      if (!tools?.validChatReaction(body?.emoji) || typeof body.selected !== 'boolean') failure(400, 'Choose one emoji to react.');
      let reactions;
      await vault().writeProjection(current => {
        const room = current.rooms.find(item => item.id === reactionMatch[1] && !item.archived);
        const message = room?.messages.find(item => item.id === reactionMatch[2] && ['user', 'agent'].includes(item.role));
        if (!message) failure(404, 'This chat message is unavailable.');
        reactions = tools.setChatReaction(message, 'owner', body.emoji, body.selected);
        return current;
      });
      return { reactions };
    }
    const roomMatch = pathname.match(/^\/api\/rooms\/([^/]+)$/);
    if (roomMatch && method === 'PATCH') {
      let room = state.rooms.find(item => item.id === roomMatch[1]);
      if (!room) failure(404, 'Room not found.');
      const body = bodyOf(options);
      if (Object.hasOwn(body, 'archiveTranscript') &&
          (body.archived !== true || Object.keys(body).length !== 2 || !body.archiveTranscript ||
           window.HexiGridCallHistory?.transcriptSnapshot(room) !== body.archiveTranscript ||
           roomTurns.has(room.id) || window.HexiGridLiveCall?.activeCall())) {
        failure(409, 'Finish the current call or reply and review the transcript before archiving.');
      }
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
        ...(message.role === 'user' && message.attachments?.length ? { attachments: structuredClone(message.attachments) } : {}),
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
    const original = pathname.match(/^\/api\/rooms\/([^/]+)\/messages\/([^/]+)\/attachments\/([^/]+)$/);
    if (original && method === 'GET') {
      const room = state.rooms.find(item => item.id === original[1]);
      const message = room?.messages.find(item => item.id === original[2] && item.role === 'user');
      const file = message?.attachments?.find(item => item.id === original[3]);
      return { data: chatOriginal(state, file) };
    }
    const userMessage = pathname.match(/^\/api\/rooms\/([^/]+)\/messages\/user$/);
    if (userMessage && method === 'POST') {
      const body = bodyOf(options);
      let input, links = [];
      if (body.attachments !== undefined) {
        const phone = await androidAgentLink();
        links = await phone?.connections() || [];
        input = await window.HexiGridBrowserChat.prepareModelAttachments(body.attachments);
        const previous = state;
        state = requireUnlocked();
        if (stateSessions.get(previous) !== authGeneration || previous.localRestoreVersion !== state.localRestoreVersion) {
          failure(409, 'The workspace changed while reading the files. Review the draft before sending.');
        }
      }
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
      checkRoomProject(room, body);
      const count = input?.files.length;
      const content = clean(body.content) || (count ? count === 1 ? 'Shared a file' : 'Shared ' + count + ' files' : '');
      if (!content) failure(400, 'Message is empty.');
      const selected = (Array.isArray(body.agentIds) ? body.agentIds : room.agentIds)
        .filter(agentId => state.agents.some(agent => agent.id === agentId));
      if (!selected.length) failure(400, 'Select at least one agent first.');
      if (count) {
        if (body.agentIds && selected.length !== body.agentIds.length) failure(409, 'An attachment recipient changed. Review the draft before sending.');
        for (const agentId of selected) {
          const agent = state.agents.find(item => item.id === agentId);
          if (links.some(link => link.agentId === agentId && link.status === 'connected' &&
              link.purpose !== 'profile-return' && link.capabilities.includes('messages'))) continue;
          const route = routeForModel(state, agent.model);
          if (!route || !['browser-cloud', 'browser-webllm'].includes(route.provider.kind)) failure(422, 'Choose a connected model for ' + agent.name + ' before attaching files.');
          assertAvailableAccountModel(state, route);
          if (input.images.length) {
            if (state.settings.tokenBudget7d || route.provider.maxInputTokens != null) failure(422, 'This connection cannot count images against the configured token limits. Remove the images or choose another connection.');
            if (route.provider.kind === 'browser-webllm' && !await window.HexiGridOnDevice?.supportsImages?.(route.model)) failure(422, 'Choose an on-device vision model or remove the images.');
          }
        }
        options.signal?.throwIfAborted();
      }
      room.agentIds = [...new Set([...room.agentIds, ...selected])];
      const message = { id: id('msg'), role: 'user', author: 'You', content, createdAt: now(), memoryProjectId: room.memoryProjectId || null };
      if (count) saveChatOriginals(state, message, input.files, selected);
      room.messages.push(message);
      await save(state);
      return { room, ownerMessageId: message.id };
    }
    const browserMessage = pathname.match(/^\/api\/rooms\/([^/]+)\/messages\/browser$/);
    if (browserMessage && method === 'POST') {
      const body = bodyOf(options);
      const content = clean(body.content).slice(0, 20000);
      const replyHash = body.replyId ? await hashText(content) : null;
      return serializeUsageReservation(async () => {
        if (vault().pendingProjection?.()) await waitForChatSave();
        const current = requireUnlocked();
        const room = current.rooms.find(item => item.id === browserMessage[1]);
        const agent = current.agents.find(item => item.id === body.agentId);
        if (!room || !agent) failure(404, 'Room or agent not found.');
        if (room.archived) failure(409, 'Restore this room before sending.');
        if (!room.agentIds.includes(agent.id)) failure(403, 'That agent is not a participant in this room.');
        const route = routeForModel(current, agent.model);
        if (route?.provider.kind !== 'browser-webllm') failure(400, 'Choose an agent assigned to an on-device browser model.');
        const source = 'browser-webllm';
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
        const silent = !replyError && content === '[NO_REPLY]';
        const noReplyReceipts = Array.isArray(current.browserNoReplyReceipts)
          ? current.browserNoReplyReceipts : (current.browserNoReplyReceipts = []);
        const priorNoReply = replyId && noReplyReceipts.find(item => item.roomId === room.id && item.replyId === replyId);
        if (priorNoReply) {
          const matches = priorNoReply.contentHash ? priorNoReply.contentHash === replyHash : silent;
          if (priorNoReply.agentId !== agent.id || !matches || replyError) failure(409, 'That reply ID belongs to a different local reply.');
          return { room, alreadySaved: true, silent: true };
        }
        const role = replyError ? 'system' : 'agent';
        const text = replyError ? `On-device model unavailable: ${replyError}` : content;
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
        const message = silent ? null : { id: id('msg'), role, agentId: agent.id, author: agent.name, content: text, transport: source, delivery: replyError ? 'failed' : 'local-only', createdAt: now(), ...safeTraceFields({ ...trace, elapsedMs: undefined }), ...(replyId ? { browserReplyId: replyId } : {}) };
        if (message) {
          window.HexiGridAndroidOwnerMemory?.captureProposal?.(current, room, agent, message, body.startedWorkMode);
          const proposalChangedReply = message.content !== text;
          window.HexiGridChatWorkMode?.applyAgentChatModeReply(room, message, body.startedWorkMode);
          if (replyHash && (proposalChangedReply || message.content !== text)) {
            message.browserReplyContentHash = replyHash;
            delete message.browserReplyOriginalContent;
          }
          if (message.content) room.messages.push(message);
          else if (replyId) noReplyReceipts.push({ roomId: room.id, replyId, agentId: agent.id, contentHash: replyHash, createdAt: now() });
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
        const receipt = addReceipt(current, { agentId: agent.id, action: `browser-model:${route.model}`, capability: 'conversation', risk: replyError ? 'medium' : 'low', status: replyError ? 'failed' : 'completed', detail: replyError || `${agent.name} ${silent ? 'chose not to reply' : 'replied'} through the browser model.`, source, roomId: room.id, turnRequestId: traceFields.turnRequestId, parentMessageId, elapsedMs });
        addActivity(current, 'chat', replyError ? `${agent.name} could not answer through the selected on-device model.` : silent ? `${agent.name} chose not to reply in this group.` : `${agent.name} answered through the selected on-device model.`);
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
            silent = parsed?.decision === 'NO_REPLY' || String(result.content || '').trim() === '[NO_REPLY]';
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
              if (!silent) {
                const previousReply = latestRoom.messages.findLast(item => item.role === 'agent' && item.agentId === currentAgent.id && item.turnRequestId === turn.requestId);
                if (parsed?.decision === 'INPUT') { steps.length = index + 1; followUpRequested = false; }
                if (parsed?.decision === 'CONTINUE' && discussion.normalizeRoomDiscussionText(content) !== discussion.normalizeRoomDiscussionText(previousReply?.content)) followUpRequested = true;
                const message = { id: id('msg'), role: 'agent', agentId: currentAgent.id, author: currentAgent.name, content,
                  transport: 'direct-browser', delivery: 'direct-browser', source: usageSource,
                  createdAt: now(), ...safeTraceFields(trace), ...(usageId ? { usageId } : {}) };
                window.HexiGridAndroidOwnerMemory?.captureProposal?.(state, latestRoom, currentAgent, message, startedWorkMode);
                window.HexiGridChatWorkMode?.applyAgentChatModeReply(latestRoom, message, startedWorkMode);
                if (message.content) latestRoom.messages.push(message);
              }
              addReceipt(state, { agentId: currentAgent.id, action: `model:${currentAgent.model}`, capability: 'conversation', source: usageSource,
                detail: `${currentAgent.name} ${silent ? 'chose not to reply' : 'replied'} through a direct browser HTTPS request.`,
                ...safeTraceFields({ ...trace, elapsedMs: result.elapsedMs ?? Date.now() - responderStartedAt }) });
            } else {
              responseOutcomes[currentAgent.id] = 'failed';
              const code = replyError?.code || replyError?.body?.code || '';
              const detail = (['ANDROID_CONTENT_RESTRICTED', 'BROWSER_TURN_CHANGED', 'LOCAL_TOKEN_BUDGET_EXHAUSTED', 'LOCAL_TOKEN_BUDGET_ROUTE_UNSUPPORTED', 'PROVIDER_INPUT_CONTEXT_LIMIT', 'PROVIDER_MODEL_NO_QUOTA', 'PROVIDER_RATE_LIMITED',
                  'usage_limit_reached', 'rate_limit_exceeded', 'insufficient_quota', providerModelUnavailableCode].includes(code) ||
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
    if (method === 'POST' && (pathname === '/api/assistant' || pathname === '/api/communication/preview')) {
      const body = bodyOf(options);
      const preview = pathname === '/api/communication/preview';
      const content = preview ? clean(body.message, 'Can you help me with this?').slice(0, 2000) : clean(body.content);
      if (!content) failure(400, 'Assistant request is empty.');
      const assistantModel = settings => settings.assistantModel ?? settings.model;
      const model = preview ? clean(body.model, state.settings.model || assistantModel(state.settings)) : assistantModel(state.settings);
      if (!preview && body.model !== undefined && body.model !== model) {
        failure(409, 'The default model changed. Refresh HexiGrid and review the model before retrying.');
      }
      const provider = selectedChatProvider(state, model);
      const generation = authGeneration;
      const checkSession = () => {
        const current = requireUnlocked();
        if (generation !== authGeneration || current.localRestoreVersion !== state.localRestoreVersion) {
          failure(409, 'The workspace changed. Please try again.');
        }
        return current;
      };
      checkUsageBudget(state);
      const messages = [
        { role: 'system', content: window.HexiGridBrowserChat.assistantPrompt(state.settings, {
          preview, guide: preview && body.guide && typeof body.guide === 'object' ? body.guide : state.settings.communicationGuide
        }) },
        { role: 'user', content }
      ];
      if (provider.kind === 'browser-webllm') {
        if (!window.HexiGridOnDevice?.complete) failure(409, 'The on-device model is unavailable. Choose another model.');
        const generated = await window.HexiGridOnDevice.complete({ modelId: routeForModel(state, model).model, model, messages });
        checkSession();
        await request('/api/usage/browser', { method: 'POST', body: JSON.stringify({ model, inputTokens: generated.inputTokens,
          outputTokens: generated.outputTokens, inputText: content, outputText: generated.content, reservationId: generated.usageReservationId }) });
        checkSession();
        return { content: generated.content, model };
      }
      const result = await completeProviderWithUsage({ model, messages, dispatchGuard(current) {
        checkSession();
        const active = selectedChatProvider(current, model);
        if ((!preview && assistantModel(current.settings) !== model) || active.baseUrl !== provider.baseUrl ||
            active.credentialRef !== provider.credentialRef || active.apiStyle !== provider.apiStyle) {
          failure(409, 'The selected model or connection changed. Review the model before retrying.');
        }
      } });
      const current = checkSession();
      if (!result.usageRecorded) {
        current.usage.push({ id: id('usage'), model, inputTokens: Number(result.inputTokens) || 0, outputTokens: Number(result.outputTokens) || 0, source: 'direct-browser', createdAt: now() });
        await save(current);
        checkSession();
      }
      return { content: result.content, model };
    }

    if (method === 'POST' && pathname === '/api/media/create/stop') {
      const stopped = Boolean(mediaCreation && !mediaCreation.saving && mediaCreation.requestId === bodyOf(options).requestId);
      if (stopped) mediaCreation.controller.abort();
      return { stopped };
    }
    if (method === 'POST' && pathname === '/api/media/create') {
      const body = bodyOf(options);
      if (mediaCreation) failure(409, 'Finish or stop the current creation first.');
      const job = mediaCreation = { requestId: body.requestId, controller: new AbortController() };
      const generation = authGeneration;
      const check = () => {
        if (generation !== authGeneration || job !== mediaCreation) failure(409, 'The workspace changed.');
      };
      try {
        const { generateStandaloneMedia } = await import('/android-media-creation.mjs');
        check();
        return await generateStandaloneMedia(body, job, { check, requireUnlocked, providerSecret, publicProvider, vault, addReceipt, failure });
      } finally {
        if (job === mediaCreation) mediaCreation = undefined;
      }
    }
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
      if (!(window.HexiGridCreationRoutes?.mediaModels(provider, 'speech') || provider.modelIds).includes(clean(body.model))) failure(400, 'Choose one of this provider’s configured speech models.');
      const { evaluatePolicy } = await import('/policy.mjs');
      const settings = requireUnlocked().settings;
      const policy = evaluatePolicy({ ...settings, ownerAction: true, capability: 'generate_media', risk: provider.local ? 'low' : 'medium' });
      if (policy.decision === 'deny') failure(403, policy.reason, { denied: true, policy });
      if (policy.decision === 'ask' && body.approved !== true) failure(409, policy.reason, { approvalRequired: true, policy });
      const result = await providerApi().speech(provider, await providerSecret(provider), { model: body.model, voice: body.voice, text: body.text });
      addReceipt(state, { action: 'generate_speech', capability: 'generate_media', risk: 'medium', detail: `${provider.name} generated a voice clip directly for this browser.` }); await save(state);
      return { media: { type: 'audio', audioBlob: result.audioBlob, mimeType: result.mimeType, model: clean(body.model), voice: clean(body.voice) } };
    }

    if (pathname === '/api/live/transcripts' && method === 'GET') return { transcripts: state.liveTranscripts || [] };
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
      const { projectWorkspaceMedia, checkWorkspaceMediaChange, workspaceMediaFilename } = await import('/workspace-media.mjs');
      const { agentFileRecordKey, projectWorkspaceAgentFiles } = await import('/workspace-agent-files.mjs');
      const { key, record } = bodyOf(options);
      const dimensions = key?.startsWith?.('dimension-file:') && await import('/workspace-dimension-files.mjs');
      state = requireUnlocked(undefined, key?.startsWith?.('attachment:') ? 'syncRead' : 'media');
      if (googleWorkspaceOwner !== subject || !googleWorkspaceRestoreAvailable(state)) failure(403, 'The Google account changed.');
      if (agentFileRecordKey(key) || dimensions) {
        const projected = (dimensions ? dimensions.projectDimensionFiles(state) : projectWorkspaceAgentFiles(state))[key];
        if (!projected || projected.path !== record?.path || projected.sha256 !== record?.sha256 || projected.size !== record?.size) {
          failure(409, 'The synced attachment changed.');
        }
        return { data: state.privateFiles.files.find(file => file.area === 'workspace' && file.path === projected.path).data };
      }
      checkWorkspaceMediaChange(projectWorkspaceMedia(state), key, record);
      const filename = workspaceMediaFilename(state, key, record);
      return { data: state.privateFiles.files.find(file => file.area === 'media' && file.path === filename).data };
    }
    if (pathname === '/api/workspace-sync/records' && ['GET', 'PUT'].includes(method)) {
      if (!googleWorkspaceRestoreAvailable(state)) failure(403, 'Open your signed-in Google workspace first.');
      const subject = googleWorkspaceOwner;
      const { applyGoogleWorkspaceRecordChanges, datedMemoryRecordKey, deviceModelAgentIds, projectGoogleWorkspaceBackupRecords, validGoogleWorkspaceFileId, workspaceRecordCheckpoint } = await import('/google-workspace-backup.mjs');
      const revision = current => current.googleWorkspaceRecords?.subject === subject ? current.googleWorkspaceRecords.fileId : null;
      function authorize(current) {
        if (stateSessions.get(state) !== authGeneration || googleWorkspaceOwner !== subject || !googleWorkspaceRestoreAvailable(current)) {
          failure(403, 'The Google account or workspace changed.');
        }
        if (current.localRestoreVersion !== state.localRestoreVersion) failure(409, 'The workspace was restored during sync.');
      }
      function assertMemoryRevision(current) {
        authorize(current);
        if (current.localRestoreVersion !== state.localRestoreVersion || current.ownerMemoryVersion !== state.ownerMemoryVersion) {
          failure(409, 'The dated memories changed during sync. Your local edits were kept.');
        }
      }
      authorize(requireUnlocked('session'));
      if (method === 'GET') {
        if (state.memoryFacts?.length) {
          const { prepareLocalFactsForDatedBackup } = await import('/local-memory-facts.mjs');
          const converted = await prepareLocalFactsForDatedBackup(state.privateFiles, state.memoryFacts);
          await vault().writeProjection(current => {
            const files = (current.privateFiles?.files || []).filter(file => file.area !== 'dated-memory');
            const areas = [...new Set([...(current.privateFiles?.areas || []), 'dated-memory'])];
            return { ...current, privateFiles: { ...current.privateFiles, areas,
              files: [...files, ...converted.files.filter(file => file.area === 'dated-memory')] }, memoryFacts: [], ownerMemoryVersion: crypto.randomUUID() };
          }, assertMemoryRevision, undefined, { previousView: 'syncWrite' });
        }
        const current = state.memoryFacts?.length ? requireUnlocked(undefined, 'syncRead') : state;
        const records = await projectGoogleWorkspaceBackupRecords(current, vault().readDatedEvents);
        const lineages = [...new Set(current.agents.map(agent => agent.continuityLineage?.id).filter(Boolean))];
        const logged = new Set((current.privateFiles?.files || []).filter(file => file.area === 'dated-memory')
          .map(file => file.path.split('/')[0]));
        authorize(requireUnlocked('session'));
        return { records, deviceModelIds: deviceModelAgentIds(current.agents, records),
          datedMemoryLineages: lineages, uninitializedMemoryLineages: lineages.filter(id => !logged.has(id)),
          pendingAgentLinkIds: (current.agentLinks || []).filter(link => link.restoreLinkSyncPending === true).map(link => link.id),
          agentLineages: current.agents.map(agent => [agent.id, agent.continuityLineage?.id ?? null]),
          deferredLinkIds: revision(current) ? current.googleWorkspaceRecords.deferredLinkIds : undefined,
          fileId: revision(current), mediaReady: current.googleWorkspaceRecords?.mediaReady === true, documentsReady: current.googleWorkspaceRecords?.documentsReady === true };
      }
      const { changes, expectedFileId, fileId, mediaData, deferredLinkIds } = workspaceChanges ?? bodyOf(options);
      const notes = new Map();
      if (!Array.isArray(changes) || changes.length > 50_000 || !validGoogleWorkspaceFileId(fileId) ||
          new Set(changes.map(change => change?.key)).size !== changes.length) failure(400, 'Invalid synced workspace records.');
      const { mediaRecordKey, prepareWorkspaceMedia, updateVaultMedia } = await import('/workspace-media.mjs');
      const { agentFileRecordKey, agentFilePath, decodeWorkspaceAgentFile } = await import('/workspace-agent-files.mjs');
      const prepared = await prepareWorkspaceMedia(changes, mediaData);
      const dimensionChanges = changes.filter(change => change?.key?.startsWith?.('dimension-file:'));
      const dimensions = dimensionChanges.length && await import('/workspace-dimension-files.mjs');
      const dimensionFiles = new Map();
      let dimensionBytes = 0;
      for (const { key, after } of dimensionChanges) {
        dimensionBytes += after?.size;
        if (dimensionBytes > 128 * 1024 * 1024) failure(413, 'The Dimension update exceeds the 128 MiB private-file limit.');
        const { bytes, ...file } = await dimensions.decodeWorkspaceDimensionFile(key, after, mediaData?.[after?.sha256]);
        dimensionFiles.set(key, file);
      }
      const agentFiles = [];
      for (const { key, after } of changes) {
        if (!agentFileRecordKey(key)) continue;
        const { bytes, ...file } = await decodeWorkspaceAgentFile(key, after, mediaData?.[after?.sha256]);
        agentFiles.push(file);
      }
      const historyChanges = changes.filter(change => datedMemoryRecordKey(change?.key));
      const datedMemoryFiles = [];
      if (historyChanges.length) {
        const { datedMemoryBackupFile, datedMemoryBackupHistory, planDatedMemoryHistoryAppend } = await import('/dated-memory-history.mjs');
        const files = state.privateFiles?.files || [];
        for (const { key, before, after } of historyChanges) {
          const lineageId = key.slice('dated-memory:'.length);
          if ((before !== null && !Array.isArray(before)) || !Array.isArray(after)) failure(400, 'Invalid dated memory history.');
          if (!state.agents.some(agent => agent.continuityLineage?.id === lineageId)) failure(409, 'The synced dated memory belongs to another agent lineage.');
          const current = await datedMemoryBackupHistory(files, lineageId, vault().readDatedEvents);
          const logs = await planDatedMemoryHistoryAppend(lineageId, current, after, before);
          for (const log of logs) datedMemoryFiles.push(await datedMemoryBackupFile(log));
        }
      }
      for (const change of changes) {
        if (change?.key?.startsWith?.('note:') && change.after) {
          notes.set(change.after.id, await window.HexiGridAndroidOwnerMemory?.normalizeSyncedNote?.(change.after));
        }
      }
      let checkReplyStops = false;
      const recordChanges = changes.filter(change => !mediaRecordKey(change.key) && !datedMemoryRecordKey(change.key) &&
        !agentFileRecordKey(change.key) && !dimensionFiles.has(change.key));
      await vault().writeProjection(current => {
        if (revision(current) !== expectedFileId) failure(409, 'The workspace record revision changed. Your local edits were kept.');
        // A checkpoint or file-only change has no chat records to merge.
        const draft = { ...current, workspaceDocuments: current.workspaceDocuments || [] };
        const next = recordChanges.length ? applyGoogleWorkspaceRecordChanges(draft, recordChanges, {
          busyChat: (id, kind) => roomTurns.has(id) || (kind === 'scope' &&
            current.rooms.find(room => room.id === id)?.messages.some(message => message.linkedTurn?.status === 'queued')),
          validateNote: note => notes.get(note.id),
        }) : draft;
        // A chat or note save based on the previous snapshot must re-read these records.
        if (changes.some(change => !/^reply-(?:progress|stop):/.test(change.key))) next.ownerMemoryVersion = crypto.randomUUID();
        updateVaultMedia(next, changes, prepared, current);
        if (dimensionChanges.length) {
          const records = dimensions.projectDimensionFiles(current);
          const bundle = next.privateFiles || { files: [], areas: [] };
          const replacements = new Map();
          for (const { key, before, after } of dimensionChanges) {
            if (dimensions.checkWorkspaceDimensionChange(records, key, before, after)) {
              replacements.set(after.path.toLowerCase(), dimensionFiles.get(key));
            }
          }
          next.privateFiles = { ...bundle, areas: [...new Set([...(bundle.areas || []), 'workspace'])],
            files: [...bundle.files.filter(file => file.area !== 'workspace' || !replacements.has(file.path.toLowerCase())),
              ...replacements.values()] };
        }
        if (agentFiles.length) {
          const bundle = next.privateFiles || { files: [], areas: [] };
          const lineages = new Set(next.agents.map(agent => agent.continuityLineage?.id));
          const paths = new Map();
          for (const item of bundle.files) if (item.area === 'workspace' && !paths.has(item.path)) paths.set(item.path, item);
          const additions = [];
          for (const file of agentFiles) {
            if (!lineages.has(agentFilePath(file.path).lineageId)) failure(409, 'The synced attachment belongs to a different agent lineage.');
            const existing = paths.get(file.path);
            if (existing && (existing.sha256 !== file.sha256 || existing.data !== file.data)) failure(409, 'A different attachment is already saved at this path.');
            if (!existing) {
              additions.push(file);
              paths.set(file.path, file);
            }
          }
          if (additions.length) next.privateFiles = { ...bundle, areas: [...new Set([...(bundle.areas || []), 'workspace'])],
            files: [...bundle.files, ...additions] };
        }
        if (datedMemoryFiles.length) {
          const bundle = next.privateFiles || { files: [], areas: [] };
          const paths = new Set(datedMemoryFiles.map(file => file.path));
          next.privateFiles = { ...bundle, areas: [...new Set([...(bundle.areas || []), 'dated-memory'])],
            files: [...bundle.files.filter(file => file.area !== 'dated-memory' || !paths.has(file.path)), ...datedMemoryFiles] };
        }
        next.googleWorkspaceRecords = workspaceRecordCheckpoint(current, subject, { fileId, deferredLinkIds });
        checkReplyStops = next.workspaceAgentProfileSync?.subject === subject && next.rooms.some(room => room.syncedReplyStop);
        return next;
      }, current => {
        authorize(current);
        if (historyChanges.length) {
          assertMemoryRevision(current);
          if (historyChanges.some(({ key }) => !current.agents.some(agent => agent.continuityLineage?.id === key.slice('dated-memory:'.length)))) {
            failure(409, 'A synced dated memory belongs to a different agent lineage.');
          }
        }
      }, undefined, { previousView: 'syncWrite' });
      // Only a pending stop needs a writable chat snapshot after the commit.
      const current = checkReplyStops ? requireUnlocked() : requireUnlocked('session');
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
      const { googleWorkspaceCheckpoint, googleWorkspaceFingerprint, validGoogleWorkspaceFileId } = await import('/google-workspace-backup.mjs');
      if (method === 'GET') {
        const fingerprint = await googleWorkspaceFingerprint(state);
        if (googleWorkspaceOwner !== subject || !googleWorkspaceRestoreAvailable(requireUnlocked('session'))) failure(401, 'The Google account changed.');
        const recordsFileId = state.googleWorkspaceRecords?.subject === subject ? state.googleWorkspaceRecords.fileId : undefined;
        return { checkpoint: checkpoint(state), fingerprint, ...(validGoogleWorkspaceFileId(recordsFileId) && { recordsFileId }) };
      }
      const body = bodyOf(options);
      const next = googleWorkspaceCheckpoint(subject, body.fileId, body.fingerprint);
      await vault().writeProjection(current => ({ ...current, googleWorkspaceSync: next }), current => {
        if (googleWorkspaceOwner !== subject || !googleWorkspaceRestoreAvailable(current) ||
            (checkpoint(current)?.fileId ?? null) !== body.expectedFileId) {
          failure(409, 'The local workspace revision changed. Your edits were kept.');
        }
      }, undefined, { previousView: 'syncCheckpoint' });
      return { checkpoint: next };
    }
    if (pathname === '/api/backup/export' && method === 'POST') {
      const body = bodyOf(options);
      const passphrase = String(body.passphrase || '');
      // The vault request already detached this state. Copy only the settings
      // we redact so a large media file is not cloned again before encryption.
      const backup = { ...state, settings: { ...state.settings } };
      delete backup.mcpServers;
      delete backup.mcpTaskHistory;
      delete backup.deviceGames;
      delete backup.agentDestinations;
      if (backup.rooms?.some(room => room.messages?.some(message => message.attachmentRecipients))) {
        backup.rooms = (await import('/chat-attachments.mjs')).portableChatRooms(backup.rooms);
      }
      if (backup.agentLinks?.length) {
        const { backupAgentLinks } = await import('/google-workspace-backup.mjs');
        backup.agentLinks = backupAgentLinks(backup.agentLinks, body.googleWorkspace === true);
      }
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
        if (googleWorkspaceOwner !== subject || !googleWorkspaceRestoreAvailable(requireUnlocked('session'))) failure(401, 'The Google account changed.');
        return { envelope, fingerprint };
      }
      const envelope = await window.HexiGridBrowserCrypto.encryptWithPassphrase({ format: 'hexigrid-standalone-backup', version: 1, state: backup }, passphrase);
      return { envelope, filename: `hexigrid-browser-backup-${new Date().toISOString().slice(0, 10)}.json` };
    }
    if (['/api/backup/import', '/api/backup/rollback'].includes(pathname) && method === 'POST') {
      const body = workspaceImport ?? bodyOf(options);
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
        if (restoreState.rooms.some(room => room.messages?.some?.(message => message?.attachmentRecipients))) {
          restoreState.rooms = (await import('/chat-attachments.mjs')).portableChatRooms(restoreState.rooms);
        }
        if (restoreState.agentLinks?.length) {
          const { restoreBackupAgentLinks } = await import('/google-workspace-backup.mjs');
          restoreState.agentLinks = restoreBackupAgentLinks(restoreState.agentLinks, restoreState.agents, googleWorkspace);
        }
        for (const room of restoreState.rooms) delete room.approvalPolicy;
        for (const agent of restoreState.agents || []) delete agent.approvalPolicy;
        restoreState.providers = incoming.providers.map(({ secret, credentialRef, ...provider }) => ({ ...provider, secret: '' }));
        if (googleWorkspace) {
          const { restoredEditableWorkspaceDocuments } = await import('/workspace-documents.mjs');
          const { restoredLinkedAgentMedia } = await import('/workspace-agent-files.mjs');
          restoreState.workspaceDocuments = restoredEditableWorkspaceDocuments(incoming);
          restoreState.linkedAgentMedia = restoredLinkedAgentMedia(incoming);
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
            workspaceRecordBase = await projectGoogleWorkspaceBackupRecords(incoming, vault().readDatedEvents);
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
      if (workspaceImport) {
        requireUnlocked('session');
        return { ok: true, workspaceRecordBase };
      }
      return { ok: true, state: await publicState(requireUnlocked(undefined, 'bootstrap')), ...(workspaceRecordBase && { workspaceRecordBase }) };
    }

    const unsupported = pathname.startsWith('/api/workspace') ? 'The browser sandbox cannot open operating-system project folders. Use downloaded/uploaded files or a paired desktop host.'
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

  function keysStorage() {
    const generation = authGeneration;
    return vault().keysStorage(() => {
      if (!active || generation !== authGeneration) failure(401, 'Reopen the workspace first.');
      requireUnlocked(true, 'budget');
    });
  }

  window.HexiGridStandalone = Object.freeze({ request, resolveMediaUrl, attachmentUrl, chatAttachmentUrl, downloadChunk, shouldFallback, isActive: () => active, keysStorage,
    mapRevision() {
      if (!active || !window.HexiGridAndroidOwnerMemory || closingWorkspace ||
          (googleWorkspaceOwner && window.HexiGridGoogle?.current()?.uid !== googleWorkspaceOwner)) return null;
      return vault()?.viewRevision?.() ?? null;
    },
    async gameLibrary(change) {
      if (!active) failure(409, 'Open this device’s workspace first.');
      const generation = authGeneration;
      const current = () => {
        if (generation !== authGeneration) failure(409, 'The workspace changed. Choose the file again.');
        return requireUnlocked(true, 'games');
      };
      const before = current();
      if (!change) return before.deviceGames || [];
      const games = before.deviceGames || [];
      const beforeEdit = JSON.stringify(games);
      const result = await change(games, current);
      if (result?.canceled) return { games, canceled:true };
      if (result?.changed) {
        await vault().writeProjection(state => ({ ...state, deviceGames:games }), previous => {
          current();
          if (previous.localRestoreVersion !== before.localRestoreVersion ||
              JSON.stringify(previous.deviceGames || []) !== beforeEdit)
            failure(409, 'The game library changed. Open it again before saving.');
        }, undefined, { previousView:'games', queueIfBusy:true });
      }
      current();
      return { games, ...result };
    },
    async phoneRoomRequest(action) {
      if (!active || temporaryGoogleWorkspace || !window.HexiGridAndroidProviderHttp) failure(403, 'Open your personal workspace on this phone.');
      const revision = vault().viewRevision();
      const state = requireUnlocked();
      const check = () => {
        if (stateSessions.get(state) !== authGeneration || revision !== vault().viewRevision() || closingWorkspace ||
            (googleWorkspaceOwner && googleWorkspaceOwner !== window.HexiGridGoogle?.current()?.uid)) {
          failure(409, 'The chat changed. Check this message again.');
        }
      };
      return action(state, () => { check(); return save(state); }, file => chatOriginal(state, file), values => addReceipt(state, values));
    },
    savePhoneProfile(project, authorize, receipt) {
      if (temporaryGoogleWorkspace || !window.HexiGridAndroidProviderHttp) failure(403, 'Open your personal workspace on this phone.');
      return vault().writeProjection(current => {
        const next = project(current);
        addReceipt(next, receipt);
        return next;
      }, authorize);
    },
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
