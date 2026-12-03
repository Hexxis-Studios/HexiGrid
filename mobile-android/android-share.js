(() => {
  const plugin = window.Capacitor?.Plugins?.HexiGridAndroidShare || window.Capacitor?.registerPlugin?.('HexiGridAndroidShare');
  if (!plugin) return;

  Promise.resolve(plugin.addListener('shareReady', event => {
    const detail = typeof event?.id === 'string' ? { id: event.id } : {};
    window.dispatchEvent(new CustomEvent('hexigrid:android-share-ready', { detail }));
  })).catch(() => {});

  window.HexiGridAndroidShare = Object.freeze({
    share: ({ text } = {}) => typeof text === 'string' ? plugin.share({ text }) : Promise.reject(new TypeError('Share text must be a string.')),
    pending: async () => {
      const result = await plugin.pending();
      return result?.available === true && typeof result.id === 'string' && typeof result.text === 'string'
        ? { id: result.id, text: result.text }
        : null;
    },
    consume: async id => {
      if (typeof id !== 'string') return false;
      return (await plugin.consume({ id }))?.consumed === true;
    }
  });
})();
