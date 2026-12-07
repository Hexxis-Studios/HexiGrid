(function installHexiGridPreferences(scope) {
  const themes = Object.freeze(['system-dark', 'system-light', 'aurora-dark', 'aurora-light',
    'ember-dark', 'sakura-light', 'moss-light', 'storybook-light']);
  const allowedKeys = new Set([
    'hexigrid-theme',
    'hexigrid-motion',
    'hexigrid-compact',
    'hexigrid-sidebar-collapsed',
    'hexigrid-signed-out',
    'hexigrid-android-workspace',
    'hexigrid-android-temporary-session',
    'hexigrid-chat-list-collapsed',
    'hexigrid-button-sounds',
    'aveniq-theme',
    'aveniq-motion',
    'aveniq-compact',
    'aveniq-button-sounds'
  ]);
  const memory = new Map();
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
  scope.HexiGridPreferences = Object.freeze({ getItem, setItem, themes, resolveTheme, clearTemporary: () => session.clear() });
  const root = scope.document?.documentElement;
  if (root?.hasAttribute('data-use-workspace-theme')) {
    const syncTheme = () => { root.dataset.theme = resolveTheme(getItem('hexigrid-theme')); };
    syncTheme();
    scope.addEventListener('storage', event => {
      if (event.key === 'hexigrid-theme' || event.key === null) syncTheme();
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);
