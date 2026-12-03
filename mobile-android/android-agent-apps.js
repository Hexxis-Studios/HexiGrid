(() => {
  const plugin = window.Capacitor?.Plugins?.HexiGridAndroidAgentApps ||
    window.Capacitor?.registerPlugin?.('HexiGridAndroidAgentApps');
  if (!plugin) return;

  window.HexiGridAndroidAgentApps = Object.freeze({
    metaAiPackage: 'com.facebook.aura',
    ilandsPackage: 'ai.ilands.app',
    status: () => plugin.status(),
    openSettings: () => plugin.openSettings(),
    sendIlandsMessage: ({ requestId, agentName, message } = {}) => plugin.sendIlandsMessage({ requestId, agentName, message }),
    complete: async ({ requestId, packageName, prompt, signal } = {}) => {
      if (signal?.aborted) throw new DOMException('The app reply was cancelled.', 'AbortError');
      const request = plugin.complete({ requestId, packageName, prompt });
      if (!signal) return request;
      let onAbort;
      const aborted = new Promise((_, reject) => {
        onAbort = () => {
          plugin.cancel({ requestId }).catch(() => {});
          reject(new DOMException('The app reply was cancelled.', 'AbortError'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
      try { return await Promise.race([request, aborted]); }
      finally { signal.removeEventListener('abort', onAbort); }
    }
  });
})();
