(() => {
  const DB_NAME = 'hexigrid-media-library';
  const DB_VERSION = 1;
  const META = 'items';
  const FILES = 'files';
  const COVERS = 'covers';
  let dbPromise;
  let guestLibrary;
  const temporary = () => window.HexiGridStandalone?.isTemporarySession?.() === true;
  const guestStores = () => guestLibrary ??= { [META]: new Map(), [FILES]: new Map(), [COVERS]: new Map() };
  window.addEventListener?.('hexigrid:temporary-workspace-closed', () => { guestLibrary = undefined; });

  function open() {
    if (dbPromise) return dbPromise;
    if (!('indexedDB' in window)) return Promise.reject(new Error('This browser does not support a saved local media library.'));
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(FILES)) db.createObjectStore(FILES);
        if (!db.objectStoreNames.contains(COVERS)) db.createObjectStore(COVERS);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('Could not open the local media library.'));
      request.onblocked = () => reject(new Error('Close another HexiGrid tab using the media library, then try again.'));
    }).catch(error => { dbPromise = null; throw error; });
    return dbPromise;
  }

  async function transaction(names, mode, action) {
    if (temporary()) {
      const library = guestStores();
      const callbacks = [];
      const stores = Object.fromEntries(names.map(name => {
        const entries = new Map(library[name]);
        return [name, {
          entries,
          get(id) {
            const request = { result: structuredClone(entries.get(id)) };
            callbacks.push(() => request.onsuccess?.());
            return request;
          },
          put(value, id = value.id) { entries.set(id, structuredClone(value)); },
          add(value) { entries.set(value.id, structuredClone(value)); },
          delete(id) { entries.delete(id); },
        }];
      }));
      const result = action(stores);
      for (const callback of callbacks) callback();
      for (const name of names) library[name] = stores[name].entries;
      return result;
    }
    return open().then(db => new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode);
      let value;
      try { value = action(Object.fromEntries(names.map(name => [name, tx.objectStore(name)]))); }
      catch (error) { tx.abort(); reject(error); return; }
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error || new Error('The local media library could not be saved.'));
      tx.onabort = () => reject(tx.error || new Error('The local media library write was cancelled, usually because this device is out of storage.'));
    }));
  }

  const requestValue = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('The local media item could not be read.'));
  });

  const store = {
    async list() {
      if (temporary()) return structuredClone([...guestStores()[META].values()]);
      const db = await open();
      return requestValue(db.transaction(META, 'readonly').objectStore(META).getAll());
    },
    async get(id) {
      if (temporary()) return structuredClone(guestStores()[META].get(id));
      const db = await open();
      return requestValue(db.transaction(META, 'readonly').objectStore(META).get(id));
    },
    async file(id) {
      if (temporary()) return guestStores()[FILES].get(id);
      const db = await open();
      return requestValue(db.transaction(FILES, 'readonly').objectStore(FILES).get(id));
    },
    async cover(id) {
      if (temporary()) return guestStores()[COVERS].get(id);
      const db = await open();
      return requestValue(db.transaction(COVERS, 'readonly').objectStore(COVERS).get(id));
    },
    save(item, file, cover) {
      const names = [META, FILES, COVERS];
      return transaction(names, 'readwrite', stores => {
        stores[META].put(item);
        if (file) stores[FILES].put(file, item.id);
        if (cover) stores[COVERS].put(cover, item.id);
      });
    },
    update(item) {
      return transaction([META], 'readwrite', stores => stores[META].put(item));
    },
    async patch(id, changes, { cover, file } = {}) {
      let updated;
      await transaction([META, FILES, COVERS], 'readwrite', stores => {
        const request = stores[META].get(id);
        request.onsuccess = () => {
          const item = request.result;
          if (!item || item.removedAt) return;
          updated = { ...item, ...changes };
          stores[META].put(updated);
          if (file) stores[FILES].put(file, id);
          if (cover) stores[COVERS].put(cover, id);
        };
      });
      if (!updated) throw new Error('This item is no longer in your library.');
      return updated;
    },
    async importEntries(items) {
      let added = 0;
      await transaction([META], 'readwrite', stores => {
        for (const item of new Map(items.map(entry => [entry.id, entry])).values()) {
          const request = stores[META].get(item.id);
          request.onsuccess = () => {
            if (request.result) return;
            stores[META].add(item);
            added++;
          };
        }
      });
      return added;
    },
    async moveToTrash(id) {
      let removed;
      await transaction([META], 'readwrite', stores => {
        const request = stores[META].get(id);
        request.onsuccess = () => {
          if (!request.result || request.result.removedAt) return;
          removed = { ...request.result, removedAt: new Date().toISOString() };
          stores[META].put(removed);
        };
      });
      return removed;
    },
    async restore({ id, removedAt }) {
      let restored;
      await transaction([META], 'readwrite', stores => {
        const request = stores[META].get(id);
        request.onsuccess = () => {
          if (!removedAt || request.result?.removedAt !== removedAt) return;
          restored = { ...request.result };
          delete restored.removedAt;
          stores[META].put(restored);
        };
      });
      return restored;
    },
    async deleteRemoved(items) {
      const deleted = [];
      if (!items.length) return deleted;
      await transaction([META, FILES, COVERS], 'readwrite', stores => {
        for (const { id, removedAt } of items) {
          const request = stores[META].get(id);
          request.onsuccess = () => {
            if (!removedAt || request.result?.removedAt !== removedAt) return;
            stores[META].delete(id); stores[FILES].delete(id); stores[COVERS].delete(id);
            deleted.push(id);
          };
        }
      });
      return deleted;
    },
    async requestPersistentStorage() {
      if (temporary()) return false;
      try { return Boolean(await navigator.storage?.persist?.()); } catch { return false; }
    },
    async estimate() {
      if (temporary()) return null;
      try { return await navigator.storage?.estimate?.() || null; } catch { return null; }
    }
  };

  window.HexiGridMediaStore = Object.freeze(store);
})();
