(function installHexiGridPreferences(scope) {
  const themes = Object.freeze(['system-dark', 'system-light', 'aurora-dark', 'aurora-light',
    'ember-dark', 'sakura-light', 'moss-light', 'storybook-light', 'christmas-dark']);
  const allowedKeys = new Set([
    'hexigrid-theme',
    'hexigrid-motion',
    'hexigrid-compact',
    'hexigrid-sidebar-collapsed',
    'hexigrid-signed-out',
    'hexigrid-android-workspace',
    'hexigrid-browser-workspace',
    'hexigrid-android-temporary-session',
    'hexigrid-chat-list-collapsed',
    'hexigrid-button-sounds',
    'aveniq-theme',
    'aveniq-motion',
    'aveniq-compact',
    'aveniq-button-sounds'
  ]);
  const memory = new Map();
  // Keep only a device timestamp under an opaque account key, never the Google ID or email.
  async function workspaceSyncTime(uid, time) {
    if (!uid || scope.HexiGridStandalone?.isTemporarySession?.() || !scope.crypto?.subtle) return;
    const digest = await scope.crypto.subtle.digest('SHA-256', new TextEncoder().encode(uid));
    const key = 'hexigrid-sync-' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    try {
      if (Number.isSafeInteger(time) && time > 0) scope.localStorage.setItem(key, String(time));
      const saved = Number(scope.localStorage.getItem(key));
      if (Number.isSafeInteger(saved) && saved > 0 && saved <= Date.now()) return saved;
    } catch { /* Device storage can be disabled. The current session still has its timestamp. */ }
  }
  const session = new Map();
  const sessionPreference = key => scope.HexiGridStandalone?.isTemporarySession?.() &&
    !['hexigrid-signed-out', 'hexigrid-android-workspace', 'hexigrid-android-temporary-session'].includes(key);

  function getItem(key) {
    if (!allowedKeys.has(key)) return null;
    if (sessionPreference(key)) return session.get(key) ?? null;
    if (memory.has(key)) return memory.get(key);
    try {
      return scope.localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function setItem(key, value) {
    if (!allowedKeys.has(key)) return;
    const storedValue = String(value);
    if (sessionPreference(key)) { session.set(key, storedValue); return; }
    try {
      scope.localStorage.setItem(key, storedValue);
      memory.delete(key);
    } catch {
      memory.set(key, storedValue);
    }
  }

  const resolveTheme = theme => themes.includes(theme) ? theme : 'aurora-light';
  scope.HexiGridPreferences = Object.freeze({ getItem, setItem, workspaceSyncTime, themes, resolveTheme, clearTemporary: () => session.clear() });
  const root = scope.document?.documentElement;
  if (root?.hasAttribute('data-use-workspace-theme')) {
    // A phone workbench shares its parent's temporary, in-memory theme.
    // Apply it in the head so a second theme never flashes during startup.
    const dialog = scope.frameElement?.closest?.('dialog#phoneWorkbench');
    const syncTheme = () => { root.dataset.theme = resolveTheme(dialog?.ownerDocument.documentElement.dataset.theme || getItem('hexigrid-theme')); };
    syncTheme();
    scope.addEventListener('storage', event => {
      if (event.key === 'hexigrid-theme' || event.key === null) syncTheme();
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);
