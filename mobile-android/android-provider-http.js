(() => {
  const plugin = window.Capacitor?.Plugins?.HexiProviderHttp || window.Capacitor?.registerPlugin?.('HexiProviderHttp');
  function base64Body(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
      reader.onerror = () => reject(new Error('The recording could not be sent. Choose the audio file again.'));
      reader.readAsDataURL(blob);
    });
  }
  async function fetchProvider(url, options = {}) {
    if (!plugin) throw new Error('Android provider connections are unavailable.');
    const signal = options.signal;
    if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
    const headers = { ...options.headers };
    let body = options.body || '';
    let multipart = false;
    if (body instanceof FormData) {
      const encoded = new Response(body);
      const blob = await encoded.blob();
      if (blob.size > 10 * 1024 * 1024 + 4096) throw new Error('The recording is too large to send.');
      body = await base64Body(blob);
      headers['content-type'] = encoded.headers.get('content-type');
      multipart = true;
    }
    if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
    const id = crypto.randomUUID();
    let rejectAbort;
    const aborted = new Promise((_, reject) => { rejectAbort = reject; });
    const cancel = () => {
      void plugin.cancel({ id }).catch(() => {});
      rejectAbort(new DOMException('Request cancelled', 'AbortError'));
    };
    try {
      const pending = plugin.request({ id, url: String(url), method: options.method || 'GET', headers, body, multipart,
        audio: options.audio === true, driveRange: options.driveRange === true });
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
      const result = await Promise.race([pending, aborted]);
      if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
      let responseBody = result.body;
      if (options.audio === true || options.driveRange === true) {
        const encoded = result.base64 || '';
        if (typeof Uint8Array.fromBase64 === 'function') responseBody = Uint8Array.fromBase64(encoded);
        else {
          const decoded = atob(encoded);
          responseBody = new Uint8Array(decoded.length);
          for (let index = 0; index < decoded.length; index++) responseBody[index] = decoded.charCodeAt(index);
        }
      }
      const responseHeaders = { 'content-type': (options.audio || options.driveRange) ? (result.contentType || 'application/octet-stream') : 'application/json' };
      if (options.driveRange && result.contentRange) responseHeaders['content-range'] = result.contentRange;
      if (result.requestId) responseHeaders['x-request-id'] = result.requestId;
      if (result.retryAfter) responseHeaders['retry-after'] = result.retryAfter;
      return new Response([204, 205, 304].includes(result.status) ? null : responseBody, { status: result.status, headers: responseHeaders });
    } catch (error) {
      if (signal?.aborted) throw new DOMException('Request cancelled', 'AbortError');
      throw error;
    } finally { signal?.removeEventListener('abort', cancel); }
  }
  window.HexiGridAndroidProviderHttp = Object.freeze({ fetch: fetchProvider,
    openGrokSignIn: url => plugin.openGrokSignIn({ url }), openHuggingFaceSignIn: url => plugin.openHuggingFaceSignIn({ url }) });
})();
