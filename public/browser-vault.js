(() => {
  const DB_NAME = 'hexigrid-standalone-v1';
  const STORE = 'vault';
  const RECORD = 'encrypted-state';
  let memoryKey = null;
  let memoryState = null;
  let committedState = null;
  let generation = 0;
  let writeSequence = 0;
  let queue = Promise.resolve();

  function database() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error('This browser could not open its private storage.'));
    });
  }

  async function record(mode, value) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const store = transaction.objectStore(STORE);
      const request = mode === 'readonly' ? store.get(RECORD) : store.put(value, RECORD);
      let result;
      request.onsuccess = () => { result = request.result; if (mode === 'readonly') { db.close(); resolve(result); } };
      request.onerror = () => { db.close(); reject(new Error('This browser could not access its encrypted storage.')); };
      transaction.oncomplete = () => { if (mode === 'readwrite') { db.close(); resolve(result); } };
      transaction.onabort = () => { db.close(); reject(new Error('This browser could not save its encrypted storage.')); };
    });
  }

  async function status() {
    const envelope = await record('readonly');
    return { configured: Boolean(envelope), unlocked: Boolean(memoryKey && memoryState) };
  }

  async function setup(passcode, initialState) {
    await queue.catch(() => {});
    if ((await status()).configured) throw new Error('A browser vault already exists on this device.');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await window.HexiGridBrowserCrypto.deriveKey(passcode, salt);
    const initial = structuredClone(initialState);
    const envelope = await window.HexiGridBrowserCrypto.seal({ marker: 'hexigrid-standalone-state', state: initial }, key, { salt: window.HexiGridBrowserCrypto.bytesToBase64(salt) });
    await record('readwrite', envelope);
    generation++;
    memoryKey = key;
    memoryState = initial;
    committedState = structuredClone(initial);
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
    committedState = structuredClone(value.state);
    generation++;
    return structuredClone(memoryState);
  }

  function lock() { generation++; memoryKey = null; memoryState = null; committedState = null; }

  function read() {
    if (!memoryKey || !memoryState) throw new Error('Unlock this browser first.');
    return structuredClone(memoryState);
  }

  function write(nextState) {
    if (!memoryKey) return Promise.reject(new Error('Unlock this browser first.'));
    const snapshot = structuredClone(nextState);
    const key = memoryKey;
    const activeGeneration = generation;
    const sequence = ++writeSequence;
    memoryState = structuredClone(snapshot);
    const operation = queue.catch(() => {}).then(async () => {
      const current = await record('readonly');
      const envelope = await window.HexiGridBrowserCrypto.seal({ marker: 'hexigrid-standalone-state', state: snapshot }, key, { salt: current.salt });
      await record('readwrite', envelope);
      if (generation === activeGeneration) committedState = structuredClone(snapshot);
    }).catch(error => {
      if (generation === activeGeneration && sequence === writeSequence) memoryState = structuredClone(committedState);
      throw error;
    });
    queue = operation;
    return operation;
  }

  async function replaceFromBackup(state) {
    const prior = read();
    await write(state);
    return prior;
  }

  window.HexiGridBrowserVault = Object.freeze({ status, setup, unlock, lock, read, write, replaceFromBackup });
})();
