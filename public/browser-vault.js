(() => {
  const DB_NAME = 'hexigrid-standalone-v1';
  const STORE = 'vault';
  const RECORD = 'encrypted-state';
  const RECOVERY = 'encrypted-before-restore';
  const TEMPORARY = 'temporary';
  let memoryKey = null;
  let memoryState = null;
  let committedState = null;
  let generation = 0;
  let writeSequence = 0;
  let projecting = 0;
  let recoveryAvailable = false;
  let queue = Promise.resolve();
  let workspaceScope = '';
  let datedBackupRead;
  const temporaryRecords = new Map();
  const mediaUrls = new Map();

  function copyWorkspace(state) {
    const bundle = state.privateFiles;
    if (!Array.isArray(bundle?.files) || !bundle.files.length) return structuredClone(state);
    // Clone mutable state and file metadata. Base64 strings are immutable and
    // can be shared without copying megabytes on every read or queued write.
    const { privateFiles, ...workspace } = state;
    const { files, ...metadata } = privateFiles;
    const detached = files.map(file => {
      if (typeof file?.data !== 'string') return structuredClone(file);
      const { data, ...fields } = file;
      return { ...structuredClone(fields), data };
    });
    return { ...structuredClone(workspace), privateFiles: { ...structuredClone(metadata), files: detached } };
  }

  function clearMediaUrls() {
    for (const url of mediaUrls.values()) URL.revokeObjectURL(url);
    mediaUrls.clear();
  }

  function mediaUrl(reference, validateModel) {
    const match = /^vault-media:([a-z0-9-]+)\/([a-f0-9]{64})$/.exec(reference);
    if (!match || !memoryKey) return '';
    const item = memoryState.media?.find(row => row.id === match[1]);
    const file = item && memoryState.privateFiles?.files?.find(row => row.area === 'media' && row.path === item.filename && row.sha256 === match[2]);
    if (!file || file.size !== item.size || file.size <= 0 || file.size > 64 * 1024 * 1024) return '';
    const model = item.type === 'avatar-model' && item.mimeType === 'model/gltf-binary';
    const image = item.type === 'image' && ['image/png', 'image/jpeg', 'image/webp'].includes(item.mimeType);
    if (!model && !image) return '';
    if (!mediaUrls.has(reference)) {
      if (typeof file.data !== 'string' || file.data.length !== 4 * Math.ceil(file.size / 3)) return '';
      try {
        const bytes = Uint8Array.fromBase64 ? Uint8Array.fromBase64(file.data) : window.HexiGridBrowserCrypto.base64ToBytes(file.data);
        if (bytes.length !== file.size) return '';
        if (model) validateModel(bytes);
        mediaUrls.set(reference, URL.createObjectURL(new Blob([bytes], { type: item.mimeType })));
      } catch { return ''; }
    }
    return mediaUrls.get(reference);
  }

  function database() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('This browser could not open its private storage.'));
    });
  }

  async function record(mode, value, authorize, { name = RECORD, recovery, scope = workspaceScope } = {}) {
    if (scope === TEMPORARY) {
      authorize?.();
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
      const request = mode === 'readonly' ? store.get(recordName) : store.put(value, recordName);
      if (recovery === null) store.delete(recoveryName);
      else if (recovery) store.put(recovery, recoveryName);
      let result;
      request.onsuccess = () => { result = request.result; if (mode === 'readonly') { db.close(); resolve(result); } };
      request.onerror = () => { db.close(); reject(new Error('This browser could not access its encrypted storage.')); };
      transaction.oncomplete = () => { if (mode === 'readwrite') { db.close(); resolve(result); } };
      transaction.onabort = () => { db.close(); reject(new Error('This browser could not save its encrypted storage.')); };
    });
  }

  async function status() {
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
    generation++;
    memoryKey = key;
    memoryState = initial;
    committedState = copyWorkspace(initial);
    recoveryAvailable = false;
  }

  async function unlock(passcode) {
    await queue.catch(() => {});
    const envelope = await record('readonly');
    if (!envelope?.salt) throw new Error('Create a browser passcode first.');
    const key = await window.HexiGridBrowserCrypto.deriveKey(passcode, window.HexiGridBrowserCrypto.base64ToBytes(envelope.salt), Number(envelope.iterations) || window.HexiGridBrowserCrypto.ITERATIONS);
    const value = await window.HexiGridBrowserCrypto.open(envelope, key);
    if (value?.marker !== 'hexigrid-standalone-state' || !value.state) throw new Error('The browser vault is not valid.');
    memoryKey = key;
    memoryState = value.state;
    committedState = copyWorkspace(value.state);
    recoveryAvailable = envelope.recoveryAvailable === true;
    generation++;
    return copyWorkspace(memoryState);
  }

  function lock() {
    clearMediaUrls();
    temporaryRecords.clear();
    generation++;
    datedBackupRead = undefined;
    memoryKey = null;
    memoryState = null;
    committedState = null;
    recoveryAvailable = false;
  }

  function read() {
    if (!memoryKey || !memoryState) throw new Error('Unlock this browser first.');
    return copyWorkspace(memoryState);
  }

  async function readDesktopFacts(state = memoryState) {
    if (!memoryKey || !memoryState) throw new Error('Unlock this browser first.');
    const restoreVersion = memoryState.localRestoreVersion;
    const archiveRevision = workspace => JSON.stringify((workspace.privateFiles?.files || [])
      .filter(file => file?.area === 'dated-memory').map(({ path, sha256 }) => [path, sha256]));
    const revision = archiveRevision(memoryState);
    if (state.localRestoreVersion !== restoreVersion || archiveRevision(state) !== revision) throw new Error('The workspace changed while reading its dated memories.');
    if (!datedBackupRead || datedBackupRead.generation !== generation || datedBackupRead.restoreVersion !== restoreVersion || datedBackupRead.revision !== revision) {
      const files = (memoryState.privateFiles?.files || []).filter(file => file?.area === 'dated-memory');
      const operation = files.length ? import('/dated-memory-history.mjs')
        .then(module => module.readDatedMemoryBackup(files)) : Promise.resolve([]);
      datedBackupRead = { generation, restoreVersion, revision, operation };
    }
    const request = datedBackupRead;
    const facts = await request.operation;
    if (request.generation !== generation || request.restoreVersion !== memoryState?.localRestoreVersion || archiveRevision(memoryState) !== request.revision) {
      throw new Error('The workspace changed while reading its dated memories.');
    }
    return facts;
  }

  function write(nextState) {
    if (!memoryKey) return Promise.reject(new Error('Unlock this browser first.'));
    if (projecting || nextState.localRestoreVersion !== memoryState.localRestoreVersion || nextState.ownerMemoryVersion !== memoryState.ownerMemoryVersion ||
        nextState.chatModeRevision !== memoryState.chatModeRevision ||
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
    const sequence = ++writeSequence;
    memoryState = copyWorkspace(snapshot);
    const operation = queue.catch(() => {}).then(async () => {
      const guard = () => {
        if (scope === TEMPORARY && generation !== activeGeneration) throw new Error('The temporary workspace closed.');
      };
      const current = await record('readonly', undefined, guard, { scope });
      const envelope = await window.HexiGridBrowserCrypto.seal({ marker: 'hexigrid-standalone-state', state: snapshot }, key,
        { salt: current.salt, recoveryAvailable: current.recoveryAvailable === true, ...(current.pinProtected ? { pinProtected: true } : {}) });
      await record('readwrite', envelope, guard, { scope });
      if (generation === activeGeneration) committedState = copyWorkspace(snapshot);
    }).catch(error => {
      if (generation === activeGeneration && sequence === writeSequence) memoryState = copyWorkspace(committedState);
      throw error;
    });
    queue = operation;
    return operation;
  }

  function writeProjection(project, authorize = () => {}, restoreAction, { queueIfBusy = false } = {}) {
    if (!memoryKey) return Promise.reject(new Error('Unlock this browser first.'));
    if (projecting && !queueIfBusy) return Promise.reject(Object.assign(new Error('A workspace update is already saving. Try again shortly.'), { status: 409 }));
    projecting++;
    const activeGeneration = generation;
    const key = memoryKey;
    const guard = () => {
      if (generation !== activeGeneration) throw Object.assign(new Error('The local workspace was locked or reopened.'), { status: 409 });
      authorize(committedState);
    };
    const operation = queue.catch(() => {}).then(async () => {
      guard();
      const current = await record('readonly');
      let source = committedState;
      if (restoreAction === 'undo') {
        const recovery = await record('readonly', undefined, guard, { name: RECOVERY });
        if (!current.recoveryAvailable || !recovery) throw Object.assign(new Error('No local restore is available to undo.'), { status: 409 });
        const saved = await window.HexiGridBrowserCrypto.open(recovery, key);
        if (saved?.marker !== 'hexigrid-standalone-state' || !saved.state) throw new Error('The saved restore point is damaged. Your current workspace was kept.');
        source = saved.state;
      }
      guard();
      const previous = committedState;
      const next = project(copyWorkspace(source), previous);
      const hasRecovery = restoreAction === 'restore' || (!restoreAction && current.recoveryAvailable === true);
      const envelope = await window.HexiGridBrowserCrypto.seal({ marker: 'hexigrid-standalone-state', state: next }, key,
        { salt: current.salt, recoveryAvailable: hasRecovery, ...(current.pinProtected ? { pinProtected: true } : {}) });
      const recovery = restoreAction === 'restore' ? current : restoreAction === 'undo' ? null : undefined;
      await record('readwrite', envelope, guard, { recovery });
      if (generation === activeGeneration) {
        if (restoreAction) clearMediaUrls();
        else if (mediaUrls.size) {
          const hashes = new Map((next.privateFiles?.files || []).filter(file => file.area === 'media').map(file => [file.path, file.sha256]));
          const active = new Set((next.media || []).map(item => `vault-media:${item.id}/${hashes.get(item.filename)}`));
          for (const [key, url] of mediaUrls) if (!active.has(key)) { URL.revokeObjectURL(url); mediaUrls.delete(key); }
        }
        committedState = next;
        memoryState = copyWorkspace(next);
        recoveryAvailable = hasRecovery;
      }
      return previous;
    }).finally(() => { projecting--; });
    queue = operation;
    return operation;
  }

  function restoreWorkspace(state, authorize, action) {
    return writeProjection((source, current) => {
      const replacement = state ? copyWorkspace(state) : source;
      replacement.localRestoreVersion = crypto.randomUUID();
      const hadSync = Boolean(replacement.agentProfileSync || current.agentProfileSync);
      delete replacement.agentProfileSync;
      const hadManagedSync = Boolean(replacement.workspaceAgentProfileSync || current.workspaceAgentProfileSync);
      delete replacement.workspaceAgentProfileSync;
      if (hadManagedSync) replacement.workspaceAgentProfileSync = { version: crypto.randomUUID(), subject: null, checkpoint: null,
        ...(current.workspaceAgentProfileSync?.disabledFor ? { disabledFor: current.workspaceAgentProfileSync.disabledFor } : {}) };
      if (hadSync) replacement.agentProfileSync = { version: crypto.randomUUID(), subject: null, checkpoint: null };
      return replacement;
    }, authorize, action);
  }

  window.HexiGridBrowserVault = Object.freeze({ status, setup, unlock, lock, read, readDesktopFacts, mediaUrl, write, writeProjection, selectWorkspace,
    hasLocalWorkspace: async () => Boolean(await record('readonly', undefined, undefined, { scope: '' })),
    hasRestorePoint: () => recoveryAvailable,
    replaceFromBackup: (state, authorize) => restoreWorkspace(state, authorize, 'restore'),
    undoBackupRestore: authorize => restoreWorkspace(null, authorize, 'undo'),
  });
})();
