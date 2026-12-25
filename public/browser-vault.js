(() => {
  const DB_NAME = 'hexigrid-standalone-v1';
  const STORE = 'vault';
  const RECORD = 'encrypted-state';
  const RECOVERY = 'encrypted-before-restore';
  const TEMPORARY = 'temporary';
  let memoryKey = null;
  let sessionSalt;
  let sessionIv;
  let changingPasscode = false;
  let unlockedWithPin = false;
  let pinSalt;
  let memoryState = null;
  // Opaque stamp for rendered views. Never retain the previous workspace just
  // to tell whether it changed. A failed write also invalidates its preview.
  let viewRevision = 0;
  function replaceMemoryState(next) {
    memoryState = next;
    viewRevision++;
  }
  let committedState = null;
  let generation = 0;
  let writeSequence = 0;
  let projecting = 0;
  let recoveryAvailable = false;
  let queue = Promise.resolve();
  let workspaceScope = '';
  let datedBackupRead;
  const datedLineages = new Map();
  const datedMemoryModule = () => import('/dated-memory-history.mjs');
  const temporaryRecords = new Map();
  const mediaUrls = new Map();

  function copyWorkspace(state) {
    const bundle = state.privateFiles;
    if (!Array.isArray(bundle?.files) || !bundle.files.length) return structuredClone(state);
    // Clone mutable state and file metadata. Base64 strings are immutable and
    // can be shared without copying megabytes on every read or queued write.
    const { privateFiles, ...workspace } = state;
    const { files, ...metadata } = privateFiles;
    const headers = files.map(file => {
      if (typeof file?.data !== 'string') return file;
      const { data, ...fields } = file;
      return fields;
    });
    const copy = structuredClone({ ...workspace, privateFiles: { ...metadata, files: headers } });
    files.forEach((file, index) => {
      if (typeof file?.data === 'string') copy.privateFiles.files[index].data = file.data;
    });
    return copy;
  }

  function clearMediaUrls(next) {
    for (const [key, entry] of mediaUrls) {
      if (next && entry.lookup(next)?.data === entry.file.data) continue;
      URL.revokeObjectURL(entry.url);
      mediaUrls.delete(key);
    }
  }

  function fileUrl(reference, lookup, contentType) {
    if (!memoryKey) return '';
    const cached = mediaUrls.get(reference);
    if (cached) return cached.url;
    const file = lookup(memoryState);
    if (!Number.isSafeInteger(file?.size) || file.size <= 0 || file.size > 64 * 1024 * 1024 ||
        typeof file.data !== 'string' || file.data.length !== 4 * Math.ceil(file.size / 3)) return '';
    try {
      const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(file.data) : window.HexiGridBrowserCrypto.base64ToBytes(file.data);
      if (bytes.length !== file.size) return '';
      const type = contentType(bytes);
      if (!type) return '';
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      mediaUrls.set(reference, { url, file, lookup });
      return url;
    } catch { return ''; }
  }

  function agentFile(state, path, agentId, parsePath) {
    const parsed = parsePath?.(path);
    if (!agentId || !parsed) return;
    const active = state.agents?.filter(agent => agent.continuityLineage?.id === parsed.lineageId &&
      agent.continuityLineage.activityState === 'active');
    if (active?.length !== 1 || active[0].id !== agentId || active[0].continuityLineage.activeAgentId !== agentId) return;
    return state.privateFiles?.files?.find(row => row.area === 'workspace' && row.path === path && row.sha256 === parsed.sha256);
  }

  function attachmentUrl(path, agentId, parsePath) {
    return fileUrl(JSON.stringify([agentId, path]), state => agentFile(state, path, agentId, parsePath), () => 'application/octet-stream');
  }

  function chatAttachmentUrl(roomId, messageId, fileId) {
    if (!/^file-[a-f0-9-]{36}$/.test(fileId)) return '';
    let original;
    return fileUrl(JSON.stringify(['chat', roomId, messageId, fileId]), state => {
      const room = state.rooms?.find(row => row.id === roomId);
      const message = room?.messages?.find(row => row.id === messageId && row.role === 'user');
      const item = message?.attachments?.find(row => row.id === fileId);
      if (!item || (original && (item.mimeType !== original.mimeType || item.name !== original.name || item.sha256 !== original.sha256))) return;
      original = item;
      const file = state.privateFiles?.files?.find(row => row.area === 'media' && row.path === fileId + '.bin' &&
        row.sha256 === item.sha256 && row.size === item.bytes);
      if (file) return { ...file, path: item.name };
    }, bytes => linkedType(bytes, 'image') === original.mimeType ? original.mimeType : 'application/octet-stream');
  }

  function linkedType(bytes, kind) {
    const tag = (offset, value) => String.fromCharCode(...bytes.subarray(offset, offset + value.length)) === value;
    if (kind === 'video' && tag(4, 'ftyp')) return 'video/mp4';
    if (kind === 'music') {
      if (tag(0, 'RIFF') && tag(8, 'WAVE')) return 'audio/wav';
      if (tag(0, 'ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224)) return 'audio/mpeg';
    }
    if (kind === 'image') {
      if (tag(0, '\x89PNG\r\n\x1a\n')) return 'image/png';
      if (tag(0, '\xff\xd8\xff')) return 'image/jpeg';
      if (tag(0, 'RIFF') && tag(8, 'WEBP')) return 'image/webp';
    }
  }

  function mediaUrl(reference, validateModel, parsePath) {
    const match = /^vault-(media|linked):([a-z0-9-]+)\/([a-f0-9]{64})$/.exec(reference);
    if (!match || !memoryKey) return '';
    const [, area, id, hash] = match;
    if (area === 'linked') {
      let kind;
      return fileUrl(reference, state => {
        for (const room of state.rooms || []) {
          const message = room.messages?.find(row => row.id === id);
          if (!message?.linkedCreation || message.role !== 'agent') continue;
          const file = agentFile(state, message.linkedCreation.file, message.agentId, parsePath);
          if (kind && kind !== message.linkedCreation.kind) return;
          kind = message.linkedCreation.kind;
          if (file?.sha256 === hash) return file;
        }
      }, bytes => linkedType(bytes, kind));
    }
    const item = memoryState.media?.find(row => row.id === id);
    if (!item) return '';
    const { type, mimeType, filename, size } = item;
    const model = type === 'avatar-model' && mimeType === 'model/gltf-binary';
    const image = type === 'image' && ['image/png', 'image/jpeg', 'image/webp'].includes(mimeType);
    const clip = (type === 'music' && ['audio/mpeg', 'audio/wav'].includes(mimeType)) || (type === 'video' && mimeType === 'video/mp4');
    if (!model && !image && !clip) return '';
    return fileUrl(reference, state => {
      if (!state.media?.some(row => row.id === id && row.type === type && row.mimeType === mimeType &&
          row.filename === filename && row.size === size)) return;
      return state.privateFiles?.files?.find(row => row.area === 'media' && row.path === filename && row.sha256 === hash && row.size === size);
    }, bytes => {
      if (model) validateModel(bytes);
      return !clip || linkedType(bytes, type) === mimeType ? mimeType : '';
    });
  }

  // Android's picker receives only a bounded slice of a currently accessible file.
  function downloadChunk(url, offset) {
    if (!memoryKey) return;
    for (const entry of mediaUrls.values()) {
      if (url !== entry.url) continue;
      const { data, size, path } = entry.file;
      if (offset === undefined) return { size, filename: path.split('/').pop() };
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size || offset % 3) return;
      return data.slice(offset / 3 * 4, offset / 3 * 4 + 262144);
    }
  }

  function database() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('This browser could not open its private storage.'));
    });
  }

  async function record(mode, value, authorize, { name = RECORD, recovery, scope = workspaceScope, keyOnly, expectedSalt, expectedIv, expectedNonce } = {}) {
    const checkPrevious = Boolean(expectedSalt) || expectedNonce !== undefined;
    function checkVersion(previous) {
      authorize?.();
      if (expectedNonce !== undefined && (expectedNonce === null ? previous !== undefined : previous?.nonce !== expectedNonce)) {
        throw new Error('HexiKeys changed in another session. Lock and reopen the vault before saving.');
      }
      if (expectedSalt && (previous?.salt !== expectedSalt || (expectedIv && previous.iv !== expectedIv))) {
        throw new Error('This workspace changed in another tab. Reopen it before saving.');
      }
    }
    if (scope === TEMPORARY) {
      checkVersion(temporaryRecords.get(name));
      if (mode === 'readonly') return temporaryRecords.get(name);
      temporaryRecords.set(name, value);
      if (recovery === null) temporaryRecords.delete(RECOVERY);
      else if (recovery) temporaryRecords.set(RECOVERY, recovery);
      return;
    }
    const recordName = scope ? `${name}:${scope}` : name;
    const recoveryName = scope ? `${RECOVERY}:${scope}` : RECOVERY;
    const db = await database();
    return new Promise((resolve, reject) => {
      try { authorize?.(); }
      catch (error) { db.close(); reject(error); return; }
      const transaction = db.transaction(STORE, mode);
      const store = transaction.objectStore(STORE);
      function put() {
        const request = store.put(value, recordName);
        if (recovery === null) store.delete(recoveryName);
        else if (recovery) store.put(recovery, recoveryName);
        return request;
      }
      const request = mode === 'readonly' ? (keyOnly && store.getKey ? store.getKey(recordName) : store.get(recordName))
        : checkPrevious ? store.get(recordName) : put();
      let result;
      request.onsuccess = () => {
        result = request.result;
        if (mode === 'readonly') { db.close(); resolve(result); }
        else if (checkPrevious) {
          // Compare and commit together so an older tab cannot undo a passcode change.
          try { checkVersion(result); }
          catch (error) {
            reject(error);
            transaction.abort();
            return;
          }
          put();
        }
      };
      request.onerror = () => { db.close(); reject(new Error('This browser could not access its encrypted storage.')); };
      transaction.oncomplete = () => { if (mode === 'readwrite') { db.close(); resolve(result); } };
      transaction.onabort = () => { db.close(); reject(new Error('This browser could not save its encrypted storage.')); };
    });
  }

  // Keep the password vault independent of workspace backups, Drive and projections.
  function keysStorage(guard) {
    const epoch = generation, scope = workspaceScope, name = 'hexikeys-v2';
    function current() {
      if (!memoryKey || !memoryState || epoch !== generation || scope !== workspaceScope) throw new Error('Reopen the workspace first.');
      guard();
    }
    current();
    return Object.freeze({
      current, temporary: scope === TEMPORARY,
      read: () => record('readonly', undefined, current, { scope, name }),
      save: (envelope, expectedNonce, active) => {
        if (!envelope?.nonce || expectedNonce === undefined) throw new Error('Invalid HexiKeys save.');
        return record('readwrite', envelope, () => { current(); active(); }, { scope, name, expectedNonce });
      },
    });
  }

  async function status() {
    // Checking the session must not pull a complete encrypted backup from
    // IndexedDB on each status poll. PIN mode cannot change in an open vault.
    if (memoryKey && memoryState) return { configured: true, unlocked: true, pinProtected: unlockedWithPin };
    const envelope = await record('readonly');
    return { configured: Boolean(envelope), unlocked: Boolean(memoryKey && memoryState), pinProtected: envelope?.pinProtected === true };
  }

  async function selectWorkspace(scope) {
    if (scope !== '' && scope !== TEMPORARY && !/^[a-f0-9]{64}$/.test(scope)) throw new Error('Invalid local workspace identifier.');
    if (scope === workspaceScope) return;
    await queue.catch(() => {});
    lock();
    workspaceScope = scope;
  }

  async function setup(passcode, initialState, { pinProtected = false } = {}) {
    await queue.catch(() => {});
    const scope = workspaceScope;
    const setupGeneration = generation;
    if ((await status()).configured) throw new Error('A browser vault already exists on this device.');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await window.HexiGridBrowserCrypto.deriveKey(passcode, salt);
    const initial = copyWorkspace(initialState);
    const envelope = await window.HexiGridBrowserCrypto.seal({ marker: 'hexigrid-standalone-state', state: initial }, key, { salt: window.HexiGridBrowserCrypto.bytesToBase64(salt), ...(pinProtected ? { pinProtected: true } : {}) });
    await record('readwrite', envelope, () => {
      if (scope !== workspaceScope || setupGeneration !== generation) throw new Error('The workspace changed during setup.');
    }, { scope });
    resetHistoryCache();
    generation++;
    memoryKey = key;
    sessionSalt = envelope.salt;
    sessionIv = envelope.iv;
    unlockedWithPin = pinProtected;
    pinSalt = pinProtected || (scope && scope !== TEMPORARY) ? envelope.salt : undefined;
    replaceMemoryState(initial);
    committedState = initial;
    recoveryAvailable = false;
  }

  async function unlock(passcode, { snapshot = true } = {}) {
    await queue.catch(() => {});
    const envelope = await record('readonly');
    if (!envelope?.salt) throw new Error('Create a browser passcode first.');
    const key = await window.HexiGridBrowserCrypto.deriveKey(passcode, window.HexiGridBrowserCrypto.base64ToBytes(envelope.salt), Number(envelope.iterations) || window.HexiGridBrowserCrypto.ITERATIONS);
    const value = await window.HexiGridBrowserCrypto.open(envelope, key);
    if (value?.marker !== 'hexigrid-standalone-state' || !value.state) throw new Error('The browser vault is not valid.');
    clearMediaUrls();
    memoryKey = key;
    sessionSalt = envelope.salt;
    sessionIv = envelope.iv;
    unlockedWithPin = envelope.pinProtected === true;
    pinSalt = unlockedWithPin || (workspaceScope && workspaceScope !== TEMPORARY) ? envelope.salt : undefined;
    replaceMemoryState(value.state);
    committedState = value.state;
    recoveryAvailable = envelope.recoveryAvailable === true;
    resetHistoryCache();
    generation++;
    if (snapshot) return copyWorkspace(memoryState);
  }

  function lock() {
    if (typeof Event === 'function') window.dispatchEvent?.(new Event('hexigrid:keys-lock'));
    window.HexiGridEmbeddedBrowser?.endSession?.();
    window.HexiGridAndroidAgentLink?.clearUploads?.();
    clearMediaUrls();
    temporaryRecords.clear();
    generation++;
    resetHistoryCache();
    memoryKey = null;
    sessionSalt = undefined;
    sessionIv = undefined;
    unlockedWithPin = false;
    pinSalt = undefined;
    replaceMemoryState(null);
    committedState = null;
    recoveryAvailable = false;
  }

  const readViews = new Map([
    ['agents', ['agents']],
    ['phoneProfile', ['agents', 'settings']],
    ['phoneProfileData', ['agents', 'settings', 'agentSkills', 'linkedAgentMedia', 'memoryFacts', 'privateFiles']],
    ['rooms', ['rooms', 'syncedFolderReviews', 'syncedFolderDecisions']],
    ['models', ['providers']],
    ['receipts', ['receipts']],
    ['transcripts', ['liveTranscripts']],
    ['budget', ['usage']],
    ['search', ['agents', 'rooms', 'memories', 'agentSkills', 'tasks', 'taskRuns']],
    ['linked', ['linkedAgentMedia']],
    ['media', ['media']],
    ['restore', ['settings']],
    ['syncWrite', ['ownerMemoryVersion']],
    ['syncRead', ['settings', 'agents', 'rooms', 'providers', 'agentSkills', 'agentLinks', 'linkedAgentMedia',
      'ownerMemoryVersion', 'memoryFacts', 'memories', 'privateFiles', 'media', 'liveTranscripts', 'deletedLiveTranscripts',
      'workspaceDocuments', 'syncedFolderReviews', 'syncedFolderDecisions', 'googleWorkspaceRecords',
      'agentFiles', 'mediaFiles', 'dimensionFiles']],
    ['syncCheckpoint', ['googleWorkspaceSync']],
    ['mcp', ['settings', 'mcpServers', 'mcpTaskHistory']],
    ['destinations', ['settings', 'agents', 'agentDestinations']],
    ['games', ['deviceGames']],
    ['bootstrap', ['settings', 'agents', 'rooms', 'activity', 'usage', 'providers', 'receipts', 'media', 'memories', 'tasks', 'taskRuns', 'taskBoardRevision', 'mcpServers', 'mcpTaskHistory',
      'liveTranscripts', 'syncedFolderReviews', 'syncedFolderDecisions']],
  ]);

  function readView(scope) {
    if (!memoryKey || !memoryState) throw new Error('Unlock this browser first.');
    const fields = readViews.get(scope);
    if (!fields) throw new Error('Unknown workspace projection.');
    const { localRestoreVersion, settings, agents, privateFiles, agentProfileSync, workspaceAgentProfileSync } = memoryState;
    const view = { localRestoreVersion };
    for (const key of fields) view[key] = memoryState[key];
    if (scope === 'models') view.settings = { model: settings.model, modelPolicy: settings.modelPolicy };
    if (scope === 'budget') view.settings = { tokenBudget7d: settings.tokenBudget7d };
    if (scope === 'linked' || scope === 'media') {
      view.agents = agents.map(({ id, continuityLineage, avatarModelId }) => ({ id, continuityLineage, avatarModelId }));
    }
    if (scope === 'syncWrite' || scope === 'syncCheckpoint' || scope === 'restore') {
      view.needsProviderMigration = Boolean(memoryState.providers?.some(provider => provider.secret));
    }
    if (scope === 'syncWrite') {
      view.agents = agents.map(({ continuityLineage }) => ({ continuityLineage }));
      view.privateFiles = { files: (privateFiles?.files || []).filter(file => file.area === 'dated-memory') };
      return copyWorkspace(view);
    }
    if (scope === 'bootstrap' || scope === 'restore') {
      view.agentProfileSync = { subject: agentProfileSync?.subject };
      view.workspaceAgentProfileSync = { subject: workspaceAgentProfileSync?.subject, disabledFor: workspaceAgentProfileSync?.disabledFor };
      // Preserve the empty-workspace restore check without copying hidden data.
      view.hasOtherRecords = ['workspaceDocuments', 'memoryFacts', 'memoryProposals', 'tasks', 'taskRuns', 'plugins',
        'pluginPublishers', 'mcpServers', 'linkedAgentMedia', 'runnerProfiles', 'harnessConnections', 'deletedLiveTranscripts',
        'agentSkills', 'evaluationCases', 'evaluationRuns'].some(key => memoryState[key]?.length);
      if (scope === 'restore') {
        view.hasOtherRecords ||= Boolean(privateFiles?.files?.length || memoryState.hasOtherRecords ||
          ['agents', 'rooms', 'usage', 'providers', 'media', 'memories', 'liveTranscripts'].some(key => memoryState[key]?.length));
      } else {
        view.privateFiles = { files: (privateFiles?.files || []).map(({ area, path, size, sha256 }) => ({ area, path, size, sha256 })) };
      }
    }
    if (scope === 'syncRead' || scope === 'phoneProfileData') return copyWorkspace(view);
    if (scope === 'media') {
      view.privateFiles = { files: (privateFiles?.files || []).filter(file => file.area === 'media' || file.area === 'workspace') };
      return copyWorkspace(view);
    }
    return structuredClone(view);
  }

  function read(scope) {
    if (!memoryKey || !memoryState) throw new Error('Unlock this browser first.');
    // Background session checks and profile sync do not need chat history,
    // media, model credentials or the full contents of the workspace.
    if (scope === 'session') return { localRestoreVersion: memoryState.localRestoreVersion };
    if (scope === 'profiles') {
      const { agents, agentProfileSync, workspaceAgentProfileSync } = memoryState;
      return structuredClone({ agentProfileSync, workspaceAgentProfileSync,
        agents: agents.map(({ id, name, role, personality, instructions, rules, appearanceDescription, color, specialties, useMemories, learnFromConversations, continuityLineage }) =>
          ({ id, name, role, personality, instructions, rules, appearanceDescription, color, specialties, useMemories, learnFromConversations, continuityLineage })) });
    }
    if (scope !== undefined) throw new Error('Unknown workspace projection.');
    return copyWorkspace(memoryState);
  }

  // Each paged map read needs one record type and all lineage identities,
  // never a deep copy of every chat, provider, project and media file.
  function readAgentRecords(agentId, collection) {
    if (!memoryKey || !memoryState) throw new Error('Unlock this browser first.');
    const { agents, settings, localRestoreVersion } = memoryState;
    const records = { agents: agents.map(({id, continuityLineage}) => ({id, continuityLineage})), localRestoreVersion };
    const own = item => item.agentId === agentId;
    if (collection === 'memory-facts') {
      records.settings = { neuralMapTypes: settings?.neuralMapTypes };
      records.memoryFacts = (memoryState.memoryFacts || []).filter(own);
      // readDesktopFacts checks the archive revision against the unlocked vault.
      records.privateFiles = { files: (memoryState.privateFiles?.files || [])
        .filter(file => file?.area === 'dated-memory').map(({area,path,sha256}) => ({area,path,sha256})) };
    } else if (collection === 'skills') records.agentSkills = (memoryState.agentSkills || []).filter(own);
    else if (collection === 'memories') records.memories = (memoryState.memories || []).filter(own);
    else throw new Error('Unknown record collection.');
    return structuredClone(records);
  }

  function resetHistoryCache() {
    datedBackupRead = undefined;
    datedLineages.clear();
  }

  const lineageFiles = (files, lineageId) => files.filter(file =>
    file?.area === 'dated-memory' && file.path?.startsWith(`${lineageId}/`));
  // Digest labels alone cannot establish that cached bytes match a restore.
  const sameFiles = (left, right) => left.length === right.length && left.every((a, index) => {
    const b = right[index];
    return a.path === b.path && a.sha256 === b.sha256 && a.size === b.size && a.data === b.data;
  });

  function retainHistoryCache() {
    datedBackupRead = undefined;
    const files = memoryState.privateFiles?.files || [];
    for (const [id, entry] of datedLineages) {
      if (!sameFiles(entry.files, lineageFiles(files, id))) datedLineages.delete(id);
    }
  }

  // Sync and map pages share one verification per unchanged lineage. Keep
  // immutable file strings, never a reference to caller-owned file metadata.
  function verifiedLineage(files, lineageId) {
    const selected = lineageFiles(files, lineageId);
    const cached = datedLineages.get(lineageId);
    if (cached && sameFiles(cached.files, selected)) return cached;
    const snapshot = selected.map(({ area, path, sha256, size, data }) => ({ area, path, sha256, size, data }));
    const events = datedMemoryModule().then(module => module.verifiedDatedMemoryEvents(snapshot, lineageId));
    const entry = { files: snapshot, events };
    datedLineages.set(lineageId, entry);
    events.catch(() => { if (datedLineages.get(lineageId) === entry) datedLineages.delete(lineageId); });
    return entry;
  }

  async function readDatedEvents(files, lineageId) {
    if (!memoryKey || !memoryState) throw new Error('Unlock this browser first.');
    const session = generation, version = memoryState.localRestoreVersion;
    const events = await verifiedLineage(files, lineageId).events;
    if (session !== generation || version !== memoryState?.localRestoreVersion) throw new Error('The workspace changed while reading its dated memories.');
    return structuredClone(events);
  }

  async function readDesktopFacts(state = memoryState, agentId) {
    if (!memoryKey || !memoryState) throw new Error('Unlock this browser first.');
    const restoreVersion = memoryState.localRestoreVersion;
    const archiveRevision = workspace => JSON.stringify((workspace.privateFiles?.files || [])
      .filter(file => file?.area === 'dated-memory').map(({ path, sha256 }) => [path, sha256]));
    const revision = archiveRevision(memoryState);
    if (state.localRestoreVersion !== restoreVersion || archiveRevision(state) !== revision) throw new Error('The workspace changed while reading its dated memories.');
    if (agentId !== undefined) {
      const session = generation;
      const lineage = workspace => workspace.agents.find(agent => agent.id === agentId)?.continuityLineage?.id;
      const id = lineage(state);
      if (id !== lineage(memoryState)) throw new Error('The memory lineage changed.');
      if (!id) return [];
      const entry = verifiedLineage(memoryState.privateFiles?.files || [], id);
      entry.facts ??= Promise.all([entry.events, datedMemoryModule()]).then(([events, module]) =>
        [...module.materializeDatedMemory(events).values()]);
      const facts = await entry.facts;
      if (session !== generation || restoreVersion !== memoryState?.localRestoreVersion || id !== lineage(memoryState) ||
          !sameFiles(entry.files, lineageFiles(memoryState.privateFiles?.files || [], id))) {
        throw new Error('The workspace changed while reading its dated memories.');
      }
      return structuredClone(facts.filter(fact => fact.agentId === agentId));
    }
    const files = (memoryState.privateFiles?.files || []).filter(file => file?.area === 'dated-memory');
    if (!datedBackupRead || datedBackupRead.generation !== generation || datedBackupRead.restoreVersion !== restoreVersion || !sameFiles(datedBackupRead.files, files)) {
      const operation = files.length ? datedMemoryModule()
        .then(module => module.readDatedMemoryBackup(files)) : Promise.resolve([]);
      datedBackupRead = { generation, restoreVersion, revision, operation, files };
    }
    const request = datedBackupRead;
    const facts = await request.operation;
    if (request.generation !== generation || request.restoreVersion !== memoryState?.localRestoreVersion || archiveRevision(memoryState) !== request.revision) {
      throw new Error('The workspace changed while reading its dated memories.');
    }
    return structuredClone(facts);
  }

  // The Android account vault has one writer. Keep only its encryption parameters
  // while unlocked so routine edits don't deserialize the entire ciphertext.
  // Browser tabs still read the shared record, and restore needs its bytes.
  function pinHeader() {
    if (pinSalt && workspaceScope !== TEMPORARY) return { salt: pinSalt, pinProtected: unlockedWithPin, recoveryAvailable };
  }

  function changePasscode(current, password, authorize) {
    if (!memoryKey || workspaceScope === TEMPORARY || unlockedWithPin || projecting || changingPasscode)
      throw new Error('Unlock your local workspace and wait for any pending save.');
    if (!current || typeof password !== 'string' || password.length < 10 || password.length > 400 || current === password)
      throw new Error('Choose a different passcode with 10 to 400 characters.');
    const start = generation, scope = workspaceScope, expectedSalt = sessionSalt;
    const guard = () => {
      if (generation !== start || scope !== workspaceScope) throw new Error('The workspace changed. Reopen it before continuing.');
      authorize();
    };
    changingPasscode = true;
    const operation = queue.catch(() => {}).then(async () => {
      const old = await record('readonly', undefined, guard, { scope });
      if (old?.salt !== expectedSalt || old.pinProtected) throw new Error('Reopen this workspace before changing the passcode.');
      const api = window.HexiGridBrowserCrypto;
      const oldKey = await api.deriveKey(current, api.base64ToBytes(old.salt), old.iterations || api.ITERATIONS);
      const value = await api.open(old, oldKey);
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      const salt = api.bytesToBase64(bytes);
      const key = await api.deriveKey(password, bytes);
      const next = await api.seal(value, key, { salt, recoveryAvailable: old.recoveryAvailable === true });
      let recovery;
      if (old.recoveryAvailable) {
        const previous = await record('readonly', undefined, guard, { name: RECOVERY, scope });
        recovery = await api.seal(await api.open(previous, oldKey), key, { salt });
      }
      await record('readwrite', next, guard, { scope, recovery, expectedSalt, expectedIv:old.iv });
      if (generation === start) {
        memoryKey = key;
        sessionSalt = salt;
        sessionIv = next.iv;
        if (pinSalt) pinSalt = salt;
      }
    }).finally(() => { changingPasscode = false; });
    queue = operation;
    return operation;
  }

  function write(nextState) {
    if (changingPasscode) return Promise.reject(new Error('Wait for the passcode change before saving.'));
    if (!memoryKey) return Promise.reject(new Error('Unlock this browser first.'));
    if (projecting || nextState.localRestoreVersion !== memoryState.localRestoreVersion || nextState.ownerMemoryVersion !== memoryState.ownerMemoryVersion ||
        nextState.chatModeRevision !== memoryState.chatModeRevision || nextState.taskBoardRevision !== memoryState.taskBoardRevision ||
        JSON.stringify(nextState.agentDestinations) !== JSON.stringify(memoryState.agentDestinations) ||
        JSON.stringify(nextState.deviceGames) !== JSON.stringify(memoryState.deviceGames) ||
        nextState.googleWorkspaceSync?.fileId !== memoryState.googleWorkspaceSync?.fileId ||
        nextState.googleWorkspaceSync?.fingerprint !== memoryState.googleWorkspaceSync?.fingerprint ||
        nextState.googleWorkspaceRecords?.fileId !== memoryState.googleWorkspaceRecords?.fileId ||
        (nextState.workspaceAgentProfileSync?.version ?? null) !== (memoryState.workspaceAgentProfileSync?.version ?? null) ||
        (nextState.agentProfileSync?.version ?? null) !== (memoryState.agentProfileSync?.version ?? null)) {
      return Promise.reject(Object.assign(new Error('The workspace changed. Refresh before saving.'), { status: 409 }));
    }
    const snapshot = copyWorkspace(nextState);
    const key = memoryKey;
    const activeGeneration = generation;
    const scope = workspaceScope;
    const header = pinHeader();
    const expectedSalt = unlockedWithPin || (scope && window.HexiGridGoogle?.native) ? undefined : sessionSalt;
    const sequence = ++writeSequence;
    clearMediaUrls(snapshot);
    replaceMemoryState(snapshot);
    const operation = queue.catch(() => {}).then(async () => {
      const guard = () => {
        if (scope === TEMPORARY && generation !== activeGeneration) throw new Error('The temporary workspace closed.');
      };
      const current = header || (expectedSalt ? { salt: expectedSalt, recoveryAvailable } : await record('readonly', undefined, guard, { scope }));
      const envelope = await window.HexiGridBrowserCrypto.seal({ marker: 'hexigrid-standalone-state', state: snapshot }, key,
        { salt: current.salt, recoveryAvailable: current.recoveryAvailable === true, ...(current.pinProtected ? { pinProtected: true } : {}) });
      await record('readwrite', envelope, guard, { scope, expectedSalt, expectedIv: sessionIv });
      if (generation === activeGeneration) { committedState = snapshot; sessionIv = envelope.iv; }
    }).catch(error => {
      if (generation === activeGeneration && sequence === writeSequence) {
        clearMediaUrls(committedState);
        replaceMemoryState(committedState);
      }
      throw error;
    });
    queue = operation;
    return operation;
  }

  function writeProjection(project, authorize = () => {}, restoreAction, { queueIfBusy = false, previousView } = {}) {
    if (changingPasscode) return Promise.reject(new Error('Wait for the passcode change before saving.'));
    if (!memoryKey) return Promise.reject(new Error('Unlock this browser first.'));
    if (projecting && !queueIfBusy) return Promise.reject(Object.assign(new Error('A workspace update is already saving. Try again shortly.'), { status: 409 }));
    projecting++;
    const activeGeneration = generation;
    const key = memoryKey;
    let previous;
    const guard = () => {
      if (generation !== activeGeneration) throw Object.assign(new Error('The local workspace was locked or reopened.'), { status: 409 });
      // Both callbacks can retain their arguments. Expose only detached data.
      previous ??= previousView ? readView(previousView) : copyWorkspace(committedState);
      authorize(previous);
    };
    const operation = queue.catch(() => {}).then(async () => {
      guard();
      const expectedSalt = unlockedWithPin || (workspaceScope && window.HexiGridGoogle?.native) ? undefined : sessionSalt;
      const current = (!restoreAction && (pinHeader() || (expectedSalt && { salt: expectedSalt, recoveryAvailable }))) || await record('readonly');
      let source;
      if (restoreAction === 'undo') {
        const recovery = await record('readonly', undefined, guard, { name: RECOVERY });
        if (!current.recoveryAvailable || !recovery) throw Object.assign(new Error('No local restore is available to undo.'), { status: 409 });
        const saved = await window.HexiGridBrowserCrypto.open(recovery, key);
        if (saved?.marker !== 'hexigrid-standalone-state' || !saved.state) throw new Error('The saved restore point is damaged. Your current workspace was kept.');
        source = saved.state;
        if (source.agentLinks?.length) {
          const { undoBackupAgentLinks } = await import('/google-workspace-backup.mjs');
          source.agentLinks = undoBackupAgentLinks(source, previous);
        }
      } else if (restoreAction !== 'restore') source = copyWorkspace(committedState);
      guard();
      const next = copyWorkspace(project(source, previous));
      const hasRecovery = restoreAction === 'restore' || (!restoreAction && current.recoveryAvailable === true);
      const envelope = await window.HexiGridBrowserCrypto.seal({ marker: 'hexigrid-standalone-state', state: next }, key,
        { salt: current.salt, recoveryAvailable: hasRecovery, ...(current.pinProtected ? { pinProtected: true } : {}) });
      const recovery = restoreAction === 'restore' ? current : restoreAction === 'undo' ? null : undefined;
      // Two open tabs must not both claim the same scheduled run.
      await record('readwrite', envelope, guard, { recovery, expectedSalt, expectedIv: sessionIv });
      if (generation === activeGeneration) {
        sessionIv = envelope.iv;
        clearMediaUrls(restoreAction ? undefined : next);
        committedState = next;
        replaceMemoryState(next);
        if (restoreAction) retainHistoryCache();
        recoveryAvailable = hasRecovery;
      }
      return previous;
    }).finally(() => { projecting--; });
    queue = operation;
    return operation;
  }

  function restoreWorkspace(state, authorize, action) {
    return writeProjection((source, current) => {
      const replacement = state ? { ...state } : source;
      // Servers, their credentials and live task handles belong to this device.
      replacement.mcpServers = current.mcpServers || [];
      replacement.mcpTaskHistory = current.mcpTaskHistory || [];
      replacement.deviceGames = current.deviceGames || [];
      replacement.agentDestinations = current.agentDestinations || [];
      replacement.localRestoreVersion = crypto.randomUUID();
      const hadSync = Boolean(replacement.agentProfileSync || current.agentProfileSync);
      delete replacement.agentProfileSync;
      // Only the encrypted local undo point can restore an active enrollment.
      // Rotate the version so a tab opened before the restore cannot write over it.
      const saved = action === 'undo' ? replacement.workspaceAgentProfileSync : null;
      const disabledFor = current.workspaceAgentProfileSync?.disabledFor || saved?.disabledFor;
      if (replacement.workspaceAgentProfileSync || current.workspaceAgentProfileSync) {
        replacement.workspaceAgentProfileSync = {
          ...(saved?.subject && !disabledFor ? saved : { subject: null, checkpoint: null }),
          ...(disabledFor ? { disabledFor } : {}),
          version: crypto.randomUUID()
        };
      }
      if (hadSync) replacement.agentProfileSync = { version: crypto.randomUUID(), subject: null, checkpoint: null };
      return replacement;
    }, authorize, action);
  }

  window.HexiGridBrowserVault = Object.freeze({ status, setup, unlock, lock, read, readView, readAgentRecords, readDesktopFacts, readDatedEvents, mediaUrl, attachmentUrl, chatAttachmentUrl, downloadChunk, write, writeProjection, selectWorkspace,
    changePasscode, keysStorage,
    hasLocalWorkspace: async () => Boolean(await record('readonly', undefined, undefined, { scope: '', keyOnly: true })),
    hasRestorePoint: () => recoveryAvailable,
    pendingProjection: () => projecting ? queue : null,
    phoneProfileScope: () => memoryKey && workspaceScope !== TEMPORARY ? workspaceScope || 'local' : null,
    viewRevision: () => memoryKey && memoryState ? viewRevision : null,
    replaceFromBackup: (state, authorize) => restoreWorkspace(state, authorize, 'restore'),
    undoBackupRestore: authorize => restoreWorkspace(null, authorize, 'undo'),
  });
})();
