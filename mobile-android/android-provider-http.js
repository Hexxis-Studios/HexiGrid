(() => {
  const plugin = window.Capacitor?.Plugins?.HexiProviderHttp || window.Capacitor?.registerPlugin?.('HexiProviderHttp');
  async function fetchProvider(url, options = {}) {
    if (!plugin) throw new Error('Android provider connections are unavailable.');
    const signal = options.signal;
    if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
    const id = crypto.randomUUID();
    let rejectAbort;
    const aborted = new Promise((_, reject) => { rejectAbort = reject; });
    const cancel = () => {
      void plugin.cancel({ id }).catch(() => {});
      rejectAbort(new DOMException('Request cancelled', 'AbortError'));
    };
    try {
      const pending = plugin.request({ id, url: String(url), method: options.method || 'GET', headers: options.headers || {}, body: options.body || '', audio: options.audio === true });
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
      const result = await Promise.race([pending, aborted]);
      if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
      let body = result.body;
      if (options.audio === true) {
        const decoded = atob(result.base64 || '');
        body = Uint8Array.from(decoded, character => character.charCodeAt(0));
      }
      return new Response([204, 205, 304].includes(result.status) ? null : body, { status: result.status, headers: { 'content-type': options.audio === true ? (result.contentType || 'application/octet-stream') : 'application/json' } });
    } catch (error) {
      if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
      throw error;
    } finally { signal?.removeEventListener('abort', cancel); }
  }
  window.HexiGridAndroidProviderHttp = Object.freeze({ fetch: fetchProvider });
})();
