(() => {
  const DIRECT_ERROR = 'DIRECT_BROWSER_UNAVAILABLE';

  function cleanUrl(value) {
    let url;
    try { url = new URL(String(value || '').trim()); } catch { throw new Error('Enter the complete provider API address.'); }
    const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname.toLowerCase());
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback && location.protocol === 'http:')) throw new Error('Direct browser connections require HTTPS. Local HTTP works only from a local HTTP page.');
    if (url.username || url.password || /[?#]/.test(url.href)) throw new Error('Use a provider base address without credentials, query parameters or a fragment.');
    return url.href.replace(/\/$/, '');
  }

  function headers(provider, secret, json = false) {
    const values = { accept: 'application/json' };
    if (json) values['content-type'] = 'application/json';
    if (provider.apiStyle === 'anthropic') {
      if (secret) values['x-api-key'] = secret;
      values['anthropic-version'] = '2023-06-01';
      values['anthropic-dangerous-direct-browser-access'] = 'true';
    } else if (provider.apiStyle === 'google-gemini') {
      if (secret) values['x-goog-api-key'] = secret;
    } else if (secret) values.authorization = `Bearer ${secret}`;
    return values;
  }

  async function requestJson(url, options, signalTimeout = 30000, apiStyle) {
    let response;
    try {
      const timeout = AbortSignal.timeout(signalTimeout);
      response = await fetch(url, { ...options, mode: 'cors', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
      const failure = new Error(local
        ? 'Can’t reach the local model. Check that its server is running on this device and the address is correct, then try again.'
        : navigator.onLine === false
          ? 'This device is offline. Reconnect and try again.'
          : window.HexiGridAndroidProviderHttp
            ? 'Can’t reach the provider. Check your connection and the provider address, then try again.'
            : 'Can’t reach the provider. Check its address and whether it accepts connections from this browser.');
      failure.code = DIRECT_ERROR;
      failure.cause = error;
      throw failure;
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401 && ['grok-oauth', 'huggingface-oauth'].includes(apiStyle)) {
        throw Object.assign(new Error('The provider rejected this session. Reconnect the account in Connections.'),
          { code: 'OAUTH_ACCESS_REJECTED', status: 401 });
      }
      if (apiStyle === 'google-gemini' && response.status === 404 && new URL(url).pathname.endsWith(':generateContent')) {
        throw new Error('Gemini could not find this model for chat. Refresh models in the Gemini connection and choose a current model.');
      }
      if (response.status === 429 && new URL(url).origin === 'https://api.x.ai') {
        const { grokRateLimitError } = await import('/grok-oauth.mjs');
        throw grokRateLimitError(response.status, body);
      }
      if (response.status === 429) {
        const quota = ['insufficient_quota', 'usage_limit_reached'].some(code => body?.error?.code === code || body?.error?.type === code);
        throw Object.assign(new Error(quota
          ? 'The provider reported insufficient quota. Check account usage or choose another connection.'
          : 'The provider reached a rate or usage limit. Try again later or check account usage.'),
        { code: 'PROVIDER_RATE_LIMITED', status: 429 });
      }
      throw new Error(response.status === 401 || response.status === 403 ? 'The provider rejected this key or its permissions.' : `The provider returned HTTP ${response.status}. Check that provider's status page and API address, then try again.`);
    }
    return body;
  }

  async function discover(provider, secret) {
    const normalized = { ...provider, baseUrl: cleanUrl(provider.baseUrl) };
    const models = await window.HexiGridCreationRoutes.readCatalog(normalized, url =>
      requestJson(url, { headers: headers(normalized, secret) }, 30000, normalized.apiStyle));
    if (!models?.length) throw new Error('The provider connected but did not return usable model IDs. Open Connection details and enter an exact model ID only if the provider documents it.');
    return { models, message: `Connected. Found ${models.length} model${models.length === 1 ? '' : 's'}.` };
  }

  function visionParts(content) {
    if (!Array.isArray(content)) return { text: String(content || ''), images: [] };
    const text = content.filter((part) => part?.type === 'text').map((part) => String(part.text || '')).join('\n');
    const images = content.filter(part => part?.type === 'image_url').map(part => {
      const url = part.image_url?.url;
      const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(url || ''));
      if (!match) throw new Error('The attached frame must be a PNG, JPEG, or WebP image.');
      if (Math.floor(match[2].length * 3 / 4) > 1536 * 1024) throw new Error('The attached frame must be smaller than 1.5 MB.');
      return { url, mimeType: match[1], base64: match[2] };
    });
    return { text, images };
  }

  function estimateTextTokens(value) {
    return Math.ceil(String(value || '').length / 4);
  }

  function enforceInputContextLimit(provider, messages) {
    const limit = provider.maxInputTokens;
    if (limit === undefined) return;
    const limitError = message => Object.assign(new Error(message), { code: 'PROVIDER_INPUT_CONTEXT_LIMIT' });
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000000) throw new Error('Input-context token limit must be an integer from 1 to 1000000.');
    if (!Array.isArray(messages)) throw limitError('This request’s input context cannot be estimated safely.');
    const text = [];
    for (const message of messages) {
      if (!message || typeof message !== 'object') throw limitError('This request’s input context cannot be estimated safely.');
      if (typeof message.content === 'string') {
        text.push(message.content);
        continue;
      }
      if (!Array.isArray(message.content)) throw limitError('This request’s input context cannot be estimated safely.');
      for (const part of message.content) {
        if (part?.type === 'text' && typeof part.text === 'string') text.push(part.text);
        else if (part?.type === 'image_url') throw limitError('The configured input-context token limit cannot be checked for image input with the available text-only estimate. Remove the image or clear this provider’s input-context limit.');
        else throw limitError('This request’s input context cannot be estimated safely.');
      }
    }
    const estimated = estimateTextTokens(text.join('\n'));
    if (estimated > limit) throw limitError(`Request exceeds this provider’s input-context limit (estimated ${estimated} tokens; limit ${limit}). Shorten the prompt or raise the configured limit.`);
  }

  function completionRequest(provider, secret, model, messages) {
    const baseUrl = cleanUrl(provider.baseUrl);
    const system = messages.filter((item) => item.role === 'system').map((item) => visionParts(item.content).text).join('\n\n');
    const conversation = messages.filter((item) => item.role !== 'system');
    if (provider.apiStyle === 'anthropic') return { url: `${baseUrl}/messages`, body: { model, max_tokens: provider.maxOutputTokens ?? 4096, system, messages: conversation.map(({ role, content }) => {
      const { text, images } = visionParts(content);
      return { role, content: images.length ? [{ type: 'text', text }, ...images.map(image => ({
        type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.base64 }
      }))] : text };
    }) } };
    if (provider.apiStyle === 'google-gemini') return { url: `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`, body: { systemInstruction: system ? { parts: [{ text: system }] } : undefined, contents: conversation.map(({ role, content }) => {
      const { text, images } = visionParts(content);
      return { role: role === 'assistant' ? 'model' : 'user', parts: [{ text }, ...images.map(image => ({
        inlineData: { mimeType: image.mimeType, data: image.base64 }
      }))] };
    }), generationConfig: { maxOutputTokens: provider.maxOutputTokens ?? 4096 } } };
    if (['openai-responses', 'grok-oauth'].includes(provider.apiStyle)) return { url: `${baseUrl}/responses`, body: { model, instructions: system || undefined, input: conversation.map(({ role, content }) => {
      const { text, images } = visionParts(content);
      return { role, content: images.length ? [{ type: 'input_text', text }, ...images.map(image => ({
        type: 'input_image', image_url: image.url
      }))] : text };
    }), ...(provider.apiStyle === 'grok-oauth' ? { store: false } : {}), ...(provider.maxOutputTokens === undefined ? {} : { max_output_tokens: provider.maxOutputTokens }) } };
    return { url: `${baseUrl}/chat/completions`, body: { model, messages, stream: false, ...(provider.maxOutputTokens === undefined ? {} : { max_tokens: provider.maxOutputTokens }) } };
  }

  function parseCompletion(provider, body) {
    if (provider.apiStyle === 'anthropic') return { content: (body.content || []).filter((item) => item?.type === 'text').map((item) => item.text).join('\n'), inputTokens: body.usage?.input_tokens, outputTokens: body.usage?.output_tokens };
    if (provider.apiStyle === 'google-gemini') return { content: (body.candidates?.[0]?.content?.parts || []).map((item) => item?.text || '').join('\n'), inputTokens: body.usageMetadata?.promptTokenCount, outputTokens: body.usageMetadata?.candidatesTokenCount };
    if (['openai-responses', 'grok-oauth'].includes(provider.apiStyle)) return { content: body.output_text || (body.output || []).flatMap((item) => item?.content || []).filter((item) => item?.type === 'output_text').map((item) => item.text).join('\n'), inputTokens: body.usage?.input_tokens, outputTokens: body.usage?.output_tokens };
    return { content: body.choices?.[0]?.message?.content, inputTokens: body.usage?.prompt_tokens, outputTokens: body.usage?.completion_tokens };
  }

  async function complete(provider, secret, model, messages, { signal, maxOutputTokens, reasoningEffort } = {}) {
    window.HexiGridCreationRoutes?.checkChatModel(provider, model);
    if (maxOutputTokens !== undefined && (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 32768)) throw new Error('Per-request output token limit must be an integer from 1 to 32768.');
    const effectiveProvider = maxOutputTokens === undefined ? provider : { ...provider, maxOutputTokens };
    enforceInputContextLimit(effectiveProvider, messages);
    const request = completionRequest(effectiveProvider, secret, model, messages);
    if (reasoningEffort) Object.assign(request.body, (await import('/provider-reasoning.mjs')).providerReasoningFields(effectiveProvider, model, reasoningEffort));
    const body = await requestJson(request.url, { method: 'POST', signal, headers: headers(provider, secret, true), body: JSON.stringify(request.body) }, 120000, provider.apiStyle);
    const result = parseCompletion(provider, body);
    if (typeof result.content !== 'string' || !result.content.trim()) throw new Error('The provider returned no text. Choose a chat-capable model.');
    return result;
  }

  async function speech(provider, secret, input) {
    const baseUrl = cleanUrl(provider.baseUrl);
    if (!['openai-chat', 'openai-responses'].includes(provider.apiStyle || 'openai-chat')) throw new Error('This speech connector requires an OpenAI-compatible audio/speech endpoint.');
    const model = String(input?.model || '').trim().slice(0, 240);
    const voice = String(input?.voice || '').trim().slice(0, 200);
    const text = String(input?.text || '').trim().slice(0, 12000);
    if (!model || !voice || !text) throw new Error('Choose a speech model and voice, then enter preview text.');
    let response;
    try {
      response = await fetch(`${baseUrl}/audio/speech`, { method: 'POST', mode: 'cors', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(180000), headers: headers(provider, secret, true), body: JSON.stringify({ model, voice: /^voice_[A-Za-z0-9_-]+$/.test(voice) ? { id: voice } : voice, input: text, response_format: 'mp3' }) });
    } catch {
      throw new Error(window.HexiGridAndroidProviderHttp
        ? 'Can’t reach the speech provider. Check your connection and the provider address, then try again.'
        : 'Can’t reach the speech provider. Check its address and whether it accepts connections from this browser.');
    }
    if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? 'The speech provider rejected this key or voice permission.' : `Speech generation failed (${response.status}).`);
    const length = Number(response.headers.get('content-length') || 0);
    if (length > 20 * 1024 * 1024) throw new Error('The generated voice clip is larger than 20 MB.');
    const mimeType = (response.headers.get('content-type') || 'audio/mpeg').split(';')[0].toLowerCase();
    if (!['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/webm', 'audio/mp4'].includes(mimeType)) throw new Error('The speech provider returned an unsupported audio format.');
    const audioBlob = await response.blob();
    if (!audioBlob.size || audioBlob.size > 20 * 1024 * 1024) throw new Error('The generated voice clip is empty or larger than 20 MB.');
    return { audioBlob, mimeType };
  }

  function usageBudgetFeedback(limit, records, now = Date.now()) {
    const configured = Number.isSafeInteger(limit) && limit > 0;
    const tokens = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
    const start = now - 7 * 86400000;
    const used = (Array.isArray(records) ? records : []).filter(item => { const time = Date.parse(item.createdAt); return Number.isFinite(time) && time >= start && time <= now; })
      .reduce((sum, item) => sum + tokens(item.inputTokens) + tokens(item.outputTokens), 0);
    return { window: '7d', limit: configured ? limit : null, used, remaining: configured ? Math.max(0, limit - used) : null,
      flag: !configured ? 'unconfigured' : used >= limit ? 'exhausted' : used >= limit * 0.8 ? 'approaching' : 'under-budget' };
  }

  window.HexiGridBrowserProviders = Object.freeze({ DIRECT_ERROR, cleanUrl, discover, complete, speech, estimateTextTokens, usageBudgetFeedback });
})();
