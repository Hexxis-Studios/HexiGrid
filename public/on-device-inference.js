(() => {
  const state = {
    module: null,
    moduleAttempt: 0,
    engine: null,
    worker: null,
    modelId: '',
    loading: null,
    progress: null,
    loadAttempt: 0,
    cancelLoad: null,
    loadingModelId: '',
    operation: null,
    turns: new Set(),
    shutdownVersion: 0
  };

  function runtimeError(message, cause) {
    const error = new Error(message);
    if (cause) error.cause = cause;
    return error;
  }

  const stopped = () => Object.assign(runtimeError('On-device generation was stopped.'), { name: 'AbortError' });

  function useEngine(operation) {
    const version = state.shutdownVersion;
    const run = () => {
      if (version !== state.shutdownVersion) throw stopped();
      return operation();
    };
    const pending = state.operation ? state.operation.catch(() => {}).then(run) : run();
    state.operation = pending;
    const clear = () => { if (state.operation === pending) state.operation = null; };
    pending.then(clear, clear);
    return pending;
  }

  function failureGuidance(error) {
    const detail = String(error?.message || error || '').slice(0, 800);
    const localOnly = ' HexiGrid will not send your prompt to a cloud model automatically.';
    if (/requires WebGPU extension|requires feature .+not yet supported/i.test(detail)) {
      return 'The selected model needs a graphics feature unavailable on this device. Choose another on-device model.' + localOnly;
    }
    if (/QuotaExceededError|storage quota|quota has been exceeded/i.test(detail)) {
      return 'The app ran out of storage for the on-device model. Remove a downloaded model you no longer use or choose a smaller model, then retry.' + localOnly;
    }
    if (/cannot handle tokenizer files|missing `model_lib`/i.test(detail)) {
      return 'This version of HexiGrid could not load the selected model’s files. Choose another on-device model.' + localOnly;
    }
    if (/out.?of.?memory|allocation|device lost|gpu|webgpu|shader|buffer size/i.test(detail)) {
      return 'This device could not start the selected model. Try a smaller model, close other GPU-heavy apps, then retry.' + localOnly;
    }
    if (/failed to fetch|network|download|http\s*[45]\d\d|connection|cors/i.test(detail)) {
      return 'The browser could not download or prepare the local model. Check your connection and available storage, then retry or choose a smaller model.' + localOnly;
    }
    return 'The local model could not prepare a reply. Retry, choose a smaller model, or use another connection.' + localOnly;
  }

  async function loadModule() {
    // Browsers retain failed module imports by URL; an explicit retry needs a fresh local URL.
    if (!state.module) state.module = import('/vendor/web-llm.js' + (state.moduleAttempt ? `?retry=${state.moduleAttempt}` : '')).catch((error) => {
      state.module = null;
      state.moduleAttempt++;
      throw runtimeError('The on-device model engine could not load. Restore the connection, then refresh supported models or reload HexiGrid.', error);
    });
    return state.module;
  }

  async function getAdapter() {
    if (!window.isSecureContext && !['localhost', '127.0.0.1'].includes(location.hostname)) return null;
    if (!('gpu' in navigator) || typeof navigator.gpu?.requestAdapter !== 'function') return null;
    try { return await navigator.gpu.requestAdapter(); } catch { return null; }
  }

  async function capabilities() {
    const adapter = await getAdapter();
    return {
      supported: Boolean(adapter),
      webgpu: Boolean(adapter),
      secureContext: Boolean(window.isSecureContext || ['localhost', '127.0.0.1'].includes(location.hostname)),
      browser: navigator.userAgentData?.brands?.map((item) => item.brand).join(', ') || navigator.userAgent,
      reason: adapter ? '' : 'This browser does not expose a usable WebGPU adapter. Use a recent browser with hardware acceleration, or connect a cloud/local model instead.'
    };
  }

  function modelRecord(record) {
    const vram = Number(record.vram_required_MB);
    return {
      id: String(record.model_id),
      label: String(record.model_id).replace(/-MLC$/, '').replace(/-Instruct/, ' Instruct').replace(/-/g, ' '),
      vramRequiredMB: Number.isFinite(vram) && vram > 0 ? Math.round(vram * 100) / 100 : null,
      lowResource: record.low_resource_required === true,
      runtime: 'WebLLM',
      free: true,
      local: true,
      browser: true
    };
  }

  async function supportedModels() {
    const capabilitiesResult = await capabilities();
    if (!capabilitiesResult.supported) return { ...capabilitiesResult, models: [] };
    const webllm = await loadModule();
    return { ...capabilitiesResult, models: (webllm.prebuiltAppConfig?.model_list || []).map(modelRecord) };
  }

  async function hasCachedModel(modelId) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,180}$/.test(String(modelId || ''))) return false;
    const webllm = await loadModule();
    return webllm.hasModelInCache(modelId, webllm.prebuiltAppConfig);
  }

  async function supportsImages(modelId) {
    const webllm = await loadModule();
    return webllm.prebuiltAppConfig.model_list.some(record =>
      record.model_id === modelId && record.model_type === webllm.ModelType.VLM);
  }

  function progressValue(value) {
    const text = String(value?.text || value?.stage || '').trim();
    const fraction = Number(value?.progress);
    return { text: text.slice(0, 240), progress: Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : null };
  }

  function ensureEngine(modelId, onProgress) {
    if (!modelId) return Promise.reject(runtimeError('Choose an on-device model first.'));
    if (state.engine && state.modelId === modelId) return Promise.resolve(state.engine);
    const attempt = ++state.loadAttempt;
    let worker = null;
    const cancelled = new Promise((_, reject) => {
      state.cancelLoad = () => {
        if (worker && state.worker === worker) releaseEngine();
        reject(runtimeError('The on-device model download was cancelled.'));
      };
    });
    state.loadingModelId = modelId;
    state.progress = onProgress || null;
    // Reserve the attempt before asynchronous catalog/engine work so concurrent callers share it.
    const preparing = (async () => {
      const catalog = await supportedModels();
      if (!catalog.supported) throw runtimeError(catalog.reason);
      if (!catalog.models.some((item) => item.id === modelId)) throw runtimeError('That on-device model is not supported by this HexiGrid runtime. Refresh the model list.');
      if (attempt !== state.loadAttempt) throw runtimeError('The on-device model download was cancelled.');
      releaseEngine();
      const webllm = await loadModule();
      if (attempt !== state.loadAttempt) throw runtimeError('The on-device model download was cancelled.');
      worker = new Worker('/on-device-worker.js', { type: 'module', name: 'hexigrid-on-device-model' });
      state.worker = worker;
      window.dispatchEvent(new CustomEvent('hexigrid:on-device-load-state', { detail: { state: 'loading', modelId, retry: false, cancel: true } }));
      const engine = await webllm.CreateWebWorkerMLCEngine(worker, modelId, {
        appConfig: webllm.prebuiltAppConfig,
        initProgressCallback: (value) => {
          if (attempt !== state.loadAttempt) return;
          const next = progressValue(value);
          state.progress?.(next);
          window.dispatchEvent(new CustomEvent('hexigrid:on-device-progress', { detail: next }));
        }
      });
      if (attempt !== state.loadAttempt) throw runtimeError('The on-device model download was cancelled.');
      return engine;
    })();
    state.loading = Promise.race([preparing, cancelled]).then((engine) => {
      if (attempt !== state.loadAttempt) throw runtimeError('The on-device model download was cancelled.');
      state.engine = engine;
      state.modelId = modelId;
      window.dispatchEvent(new CustomEvent('hexigrid:on-device-load-state', { detail: { state: 'ready', retry: false, cancel: false } }));
      return engine;
    }).catch((error) => {
      if (attempt !== state.loadAttempt) throw runtimeError('The on-device model download was cancelled.');
      if (worker && state.worker === worker) releaseEngine();
      const message = worker ? failureGuidance(error) : String(error?.message || failureGuidance(error));
      window.dispatchEvent(new CustomEvent('hexigrid:on-device-load-state', { detail: { state: 'failed', modelId, retry: true, cancel: false, message } }));
      throw runtimeError(message, error);
    }).finally(() => {
      if (attempt !== state.loadAttempt) return;
      state.loading = null;
      state.loadingModelId = '';
      state.progress = null;
      state.cancelLoad = null;
    });
    return state.loading;
  }

  function cancelLoad() {
    if (!state.loading) return false;
    ++state.loadAttempt;
    state.cancelLoad?.();
    state.loading = null;
    state.loadingModelId = '';
    state.cancelLoad = null;
    state.progress = null;
    window.dispatchEvent(new CustomEvent('hexigrid:on-device-load-state', { detail: { state: 'cancelled', retry: true, cancel: false, message: 'The on-device model download was cancelled. Retry when ready.' } }));
    return true;
  }

  async function complete(options) {
    const caller = options.signal;
    if (caller?.aborted) throw stopped();
    const turn = new AbortController();
    const cancel = () => turn.abort();
    caller?.addEventListener('abort', cancel, { once: true });
    state.turns.add(turn);
    let begun = false;
    const queuedStop = new Promise((_, reject) => {
      turn.signal.addEventListener('abort', () => { if (!begun) reject(stopped()); }, { once: true });
    });
    try {
      const completion = useEngine(() => {
        begun = true;
        return generate({ ...options, signal: turn.signal });
      });
      return await Promise.race([completion, queuedStop]);
    } finally {
      caller?.removeEventListener('abort', cancel);
      state.turns.delete(turn);
    }
  }

  async function generate({ modelId, model = '', agentId = null, messages, roomId = null, turnRequestId = null, parentMessageId = null, workspaceContextTag, signal, onProgress, maxOutputTokens = 512 }) {
    if (typeof modelId !== 'string' || !modelId.trim()) throw runtimeError('Choose an on-device model first.');
    const check = () => { if (signal.aborted) throw stopped(); };
    check();
    if (!Array.isArray(messages) || !messages.length) throw runtimeError('The on-device request did not contain a conversation.');
    const tokenLimit = Number.isSafeInteger(maxOutputTokens) ? Math.max(1, Math.min(512, maxOutputTokens)) : 512;
    const version = state.shutdownVersion;
    let preparing = false;
    let generating = false;
    let engine;
    let timeout;
    let rejectStopped;
    const cancellation = new Promise((_, reject) => { rejectStopped = reject; });
    const abort = () => {
      if (preparing) cancelLoad();
      if (!generating || version !== state.shutdownVersion) { rejectStopped(stopped()); return; }
      try { engine.interruptGenerate(); } catch { /* An unresponsive worker is terminated below. */ }
      timeout = setTimeout(() => {
        if (engine === state.engine) releaseEngine();
        rejectStopped(stopped());
      }, 1500);
    };
    signal.addEventListener('abort', abort, { once: true });
    let usageReservation = null;
    const reportUnconfirmed = reservation => {
      if (reservation?.reservationId) {
        void Promise.resolve(window.hexigridMarkUsageUnconfirmed?.({ model: model || modelId, reservationId: reservation.reservationId })).catch(() => {});
      }
    };
    const reply = (async () => {
      await window.hexigridCheckUsageBudget?.();
      check();
      preparing = true;
      engine = await ensureEngine(modelId, onProgress);
      preparing = false;
      check();
      // Reuse the active model's @mlc-ai/web-llm catalog override. Reserve
      // output space before estimating input and recording the usage hold.
      const catalog = (await state.module)?.prebuiltAppConfig?.model_list;
      const contextTokens = catalog?.find(item => item.model_id === modelId)?.overrides?.context_window_size;
      if (Number.isSafeInteger(contextTokens) && contextTokens > 0) {
        messages = window.HexiGridBrowserChat?.fitRoomMessages?.(messages, (contextTokens - tokenLimit) * 4, 'webllm') ?? messages;
      }
      check();
      // The text reservation must never carry the owner's local image bytes.
      const inputText = messages.map(item => `${item.role || 'user'}\n${Array.isArray(item.content)
        ? item.content.map(part => part.type === 'text' ? part.text : '[image]').join('\n')
        : item.content}`).join('\n\n');
      usageReservation = await window.hexigridCheckUsageBudget?.({ model: model || modelId, agentId, inputText, maxOutputTokens: tokenLimit, roomId, turnRequestId, parentMessageId, workspaceContextTag });
      if (signal.aborted) { reportUnconfirmed(usageReservation); usageReservation = null; }
      check();
      const dispatchStartedAt = Date.now();
      generating = true;
      onProgress?.({ generating: true, processingPrompt: true });
      const stream = await engine.chat.completions.create({ messages, temperature: 0.7, max_tokens: Math.min(tokenLimit, usageReservation?.outputTokenLimit || tokenLimit), stream: true, stream_options: { include_usage: true } });
      let content = '';
      let usage = null;
      let nextProgressAt = 0;
      for await (const chunk of stream) {
        if (signal.aborted) continue;
        if (chunk?.usage) usage = chunk.usage;
        const delta = chunk?.choices?.[0]?.delta?.content;
        if (!delta) continue;
        content += delta;
        const now = Date.now();
        if (now < nextProgressAt) continue;
        nextProgressAt = now + 250;
        onProgress?.({ text: window.HexiGridAndroidContent ? 'Generating…' : content.slice(-240), progress: null, generating: true, characters: content.length });
      }
      check();
      if (!content.trim()) throw runtimeError('The on-device model returned no text. Try a smaller model or another connection.');
      if (window.HexiGridAndroidContent) content = window.HexiGridAndroidContent.filter(content);
      return { content: content.trim().slice(0, 20000), inputTokens: Number.isSafeInteger(usage?.prompt_tokens) ? usage.prompt_tokens : null, outputTokens: Number.isSafeInteger(usage?.completion_tokens) ? usage.completion_tokens : null, modelId, elapsedMs: Math.max(0, Date.now() - dispatchStartedAt),
        ...(usageReservation?.reservationId ? { usageReservationId: usageReservation.reservationId } : {}) };
    })();
    try { return await Promise.race([reply, cancellation]); }
    catch (error) {
      reportUnconfirmed(usageReservation);
      if (signal.aborted) throw stopped();
      if (generating && engine === state.engine) releaseEngine();
      if (error?.body?.code === 'BROWSER_TURN_CHANGED') throw Object.assign(error, { code: error.body.code });
      if (!generating) throw error;
      throw runtimeError(failureGuidance(error), error);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
    }
  }

  function retryLoad(modelId) {
    if (typeof modelId !== 'string' || !modelId.trim()) throw runtimeError('Choose an on-device model first.');
    if (state.loading && state.loadingModelId === modelId && !state.turns.size) return state.loading;
    return useEngine(() => ensureEngine(modelId));
  }

  function releaseEngine() {
    const worker = state.worker;
    state.engine = null;
    state.worker = null;
    state.modelId = '';
    worker?.terminate();
  }

  function unload() {
    ++state.shutdownVersion;
    for (const turn of state.turns) turn.abort();
    cancelLoad();
    releaseEngine();
  }

  function clearCache(modelId) {
    if (!modelId || !/^[A-Za-z0-9][A-Za-z0-9._-]{1,180}$/.test(modelId)) return Promise.reject(runtimeError('The browser model identifier is invalid.'));
    if (state.loadingModelId === modelId) cancelLoad();
    return useEngine(async () => {
      const webllm = await loadModule();
      if (state.modelId === modelId) releaseEngine();
      await webllm.deleteModelAllInfoInCache(modelId, webllm.prebuiltAppConfig);
    });
  }

  window.HexiGridOnDevice = Object.freeze({ capabilities, supportedModels, supportsImages, hasCachedModel, complete, unload, clearCache, cancelLoad, retryLoad, retry: (options) => complete(options), activeModel: () => state.modelId, failureGuidance });
  window.addEventListener?.('pagehide', unload);
})();
