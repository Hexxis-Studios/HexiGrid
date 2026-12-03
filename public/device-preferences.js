(function installHexiGridPreferences(scope) {
  const themes = Object.freeze(['system-dark', 'system-light', 'aurora-dark', 'aurora-light',
    'ember-dark', 'sakura-light', 'moss-light', 'storybook-light']);
  const allowedKeys = new Set([
    'hexigrid-theme',
    'hexigrid-motion',
    'hexigrid-compact',
    'hexigrid-sidebar-collapsed',
    'hexigrid-chat-list-collapsed',
    'hexigrid-button-sounds',
    'aveniq-theme',
    'aveniq-motion',
    'aveniq-compact',
    'aveniq-button-sounds'
  ]);
  const memory = new Map();

  function getItem(key) {
    if (!allowedKeys.has(key)) return null;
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
    try {
      scope.localStorage.setItem(key, storedValue);
      memory.delete(key);
    } catch {
      memory.set(key, storedValue);
    }
  }

  const resolveTheme = theme => themes.includes(theme) ? theme : 'aurora-dark';
  scope.HexiGridPreferences = Object.freeze({ getItem, setItem, themes, resolveTheme });
  const root = scope.document?.documentElement;
  if (root?.hasAttribute('data-use-workspace-theme')) {
    const syncTheme = () => { root.dataset.theme = resolveTheme(getItem('hexigrid-theme')); };
    syncTheme();
    scope.addEventListener('storage', event => {
      if (event.key === 'hexigrid-theme' || event.key === null) syncTheme();
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);
