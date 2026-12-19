(() => {
  const plugin = window.Capacitor?.Plugins?.HexiProviderKey || window.Capacitor?.registerPlugin?.('HexiProviderKey');
  const requirePlugin = () => { if (!plugin) throw new Error('Android protected key storage is unavailable.'); return plugin; };
  window.HexiGridAndroidProviderKeys = Object.freeze({
    put: (ref, value) => requirePlugin().put({ ref, value }),
    get: async (ref, { optional = false } = {}) => (await requirePlugin().get({ ref, optional })).value,
    remove: ref => requirePlugin().remove({ ref })
  });
})();
