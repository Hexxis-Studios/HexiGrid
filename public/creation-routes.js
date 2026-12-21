// Shared by the desktop engine and picker. Never infer a subscription entitlement from a plan label.
(() => {
  const xaiApi = 'https://api.x.ai/v1';
  function imagineKind(model) {
    return /^grok-imagine-(image|video)(?:-\d+(?:\.\d+)*(?:-lite)?)?$/.exec(model)?.[1] || '';
  }
  function kindFor(model) {
    if (/^lyria-(?!realtime)/i.test(model)) return 'music';
    if (/^gemini-omni-/i.test(model)) return 'video';
    if (/^(gemini-.*(image|nano-banana)|gpt-image-|dall-e-)/i.test(model)) return 'image';
    return imagineKind(model);
  }
  function isOpenCodeApi(provider) {
    return /^https:\/\/opencode\.ai\/(?:zen|inference\/openai)\/v1\/?$/.test(provider?.baseUrl);
  }
  function openCodeOnly(provider, id) {
    return isOpenCodeApi(provider) && (id === 'big-pickle' || /-free$/.test(id));
  }
  function modelKind(provider, model) {
    const reported = isOpenCodeApi(provider) && provider.modelKinds?.[model];
    if (['image', 'speech', 'realtime'].includes(reported)) return reported;
    if (isOpenCodeApi(provider)) return openCodeOnly(provider, model) ? 'opencode' : '';
    if (provider.baseUrl === xaiApi) return imagineKind(model);
    if (provider.apiStyle === 'google-gemini' && !imagineKind(model)) return kindFor(model);
    if (provider.baseUrl === 'https://api.openai.com/v1' && kindFor(model) === 'image') return 'image';
    return '';
  }
  function mediaOnly(provider, model) {
    return Boolean(modelKind(provider, model));
  }
  function catalogKinds(models) {
    return Object.fromEntries(models.filter(m => m.kind).map(m => [m.id, m.kind]));
  }
  function savedKinds(provider, ids) {
    if (!isOpenCodeApi(provider) || !provider.modelKinds) return {};
    const modelKinds = Object.fromEntries(ids.filter(id =>
      ['image', 'speech', 'realtime'].includes(provider.modelKinds[id])).map(id => [id, provider.modelKinds[id]]));
    return { modelKinds };
  }
  function mediaModels(provider, kind) {
    const ids = provider?.modelIds || [];
    return isOpenCodeApi(provider) && provider.modelKinds ? ids.filter(id => modelKind(provider, id) === kind) : ids;
  }
  function checkChatModel(provider, model) {
    if (openCodeOnly(provider, model)) throw new Error('This free model needs OpenCode CLI. Open Connections → Models & providers → OpenCode on a computer to connect it.');
    if (mediaOnly(provider, model)) throw new Error('Choose a chat model. This model is for media only.');
  }
  // Follow opaque page tokens on the configured origin. Publish only a complete read.
  async function readCatalog(provider, request) {
    const gemini = provider.apiStyle === 'google-gemini';
    const openCode = isOpenCodeApi(provider);
    const root = provider.baseUrl + '/models' + (gemini ? '?pageSize=1000' : '');
    const models = new Map(), seen = new Set();
    let url = root;
    do {
      const body = await request(url);
      const items = gemini ? body?.models : body?.data;
      if (!Array.isArray(items)) {
        if (!seen.size) return null;
        throw new Error('Gemini returned an incomplete model list. Refresh models to try again.');
      }
      let malformed = 0;
      for (const item of items) {
        const id = String((gemini && item?.name) || item?.id || item?.name || '').replace(/^models\//, '').trim();
        if (!/^[^\s,]{1,240}$/.test(id)) { malformed++; continue; }
        if (models.has(id)) continue;
        if (gemini && Array.isArray(item.supportedGenerationMethods) &&
            !item.supportedGenerationMethods.includes('generateContent') && !kindFor(id)) continue;
        let kind;
        if (openCode) {
          if (item.enabled === false) continue;
          if (item.type && item.type !== 'chat') {
            if (!['image', 'speech', 'realtime'].includes(item.type) || !provider.capabilities?.includes(item.type)) continue;
            if (item.type === 'image' && item.api?.images?.base_url && item.api.images.base_url !== 'https://opencode.ai/inference/openai/v1') continue;
            kind = item.type;
          } else if (openCodeOnly(provider, id) || (item.cost?.text?.input?.price === 0 && item.cost?.text?.output?.price === 0)) continue;
        }
        models.set(id, { id, label: String(item.displayName || item.name || id).replace(/^models\//, '').slice(0, 240),
          pricing: item.pricing || item.cost || null, ...(kind && { kind }) });
      }
      if (malformed && malformed === items.length) {
        if (seen.size) throw new Error('Gemini returned an incomplete model list. Refresh models to try again.');
        return null;
      }
      const token = gemini && body.nextPageToken;
      if (!gemini || token === undefined || token === null || token === '') break;
      if (typeof token !== 'string' || token.length > 4096 || seen.has(token) || seen.size >= 20) {
        throw new Error('Gemini returned an incomplete model list. Refresh models to try again.');
      }
      seen.add(token);
      url = root + '&pageToken=' + encodeURIComponent(token);
    } while (true);
    if (openCode && !models.size) throw new Error('OpenCode returned no usable API models. For free chat, use OpenCode CLI on a computer.');
    if (gemini && models.size > 300) throw new Error('Gemini returned more than 300 usable models. Enter the model IDs you want in Connection details.');
    return [...models.values()].slice(0, 300);
  }
  function route(provider, model, kind) {
    if (!provider?.enabled || provider.invalid || provider.requiresLocalApproval ||
        !provider.modelIds?.includes(model) || !['image','video','music'].includes(kind)) return '';
    // Sign in with ChatGPT excludes hosted generation tools, even on paid plans.
    if (provider.apiStyle === 'chatgpt-plan') return '';
    if (provider.apiStyle === 'google-gemini') {
      return !imagineKind(model) && provider.hasKey && provider.baseUrl === 'https://generativelanguage.googleapis.com/v1beta' &&
        kindFor(model) === kind ? 'google' : '';
    }
    if (!['openai-chat','openai-responses',undefined].includes(provider.apiStyle)) return '';
    if (provider.baseUrl === xaiApi) return provider.hasKey && imagineKind(model) === kind ? 'xai' : '';
    if (provider.baseUrl === 'https://api.openai.com/v1') return kind === 'image' && provider.hasKey && /^gpt-image-/.test(model) ? 'images' : '';
    if (isOpenCodeApi(provider) && provider.modelKinds && modelKind(provider, model) !== kind) return '';
    return kind === 'image' && provider.capabilities?.includes('image') ? 'images' : '';
  }
  function imageSizes(provider, model) {
    if (provider?.id === 'native-codex-image') return ['1024x1024','1536x1024','1024x1536'];
    const target = route(provider, model, 'image');
    if (target === 'google' || target === 'xai') return ['1:1','3:2','2:3','16:9','9:16','4:3','3:4'];
    if (target !== 'images') return [];
    const sizes = ['1024x1024','1536x1024','1024x1536'];
    if (!/^gpt-image-/i.test(model)) sizes.push('512x512');
    return sizes;
  }
  function intent(text) {
    const match = /^(?:hey[ ,]+[\w-]+[,! ]+)?(?:(?:could|can|would|will) you |i(?:'d like| want) you to )?(?:please )?(?:make|create|generate|draw|paint|compose|render|produce|design|write)\s+(?:me\s+)?(?:(?:a|an|the|some|my|our)\s+)?(?:[\w-]+\s+){0,3}?(image|picture|illustration|photo|painting|portrait|drawing|artwork|logo|wallpaper|video|movie|animation|music|song|soundtrack|instrumental|beat|jingle)\b/i.exec(text);
    if (!match || /\b(?:prompt|tutorial|description|lyrics|script|storyboard|outline|idea|plan|code|guide|caption|player|generator|editor|app)\b/i.test(text)) return '';
    return /video|movie|animation/i.test(match[1]) ? 'video' : /music|song|soundtrack|instrumental|beat|jingle/i.test(match[1]) ? 'music' : 'image';
  }
  function standaloneRoute(provider, model, kind) {
    const target = route(provider, model, kind);
    // Only the known API origins have a supported direct download format.
    if (target === 'images' && provider.baseUrl !== 'https://api.openai.com/v1') return '';
    return target;
  }
  function googleRequest(model, prompt, kind, size) {
    return { model, input: prompt, store: false,
      ...(kind === 'image' ? { response_format: { type:'image', ...(size && { aspect_ratio:size }) } } : {}) };
  }
  function googleOutput(payload, kind) {
    const part = payload.steps?.filter(step => step.type === 'model_output')
      .flatMap(step => step.content || []).find(item => item.type === (kind === 'music' ? 'audio' : kind) && item.data);
    if (!part) throw new Error('Google did not return a playable ' + kind + ' file.');
    return part.data;
  }
  function imageRequest(model, prompt, size = '1024x1024') {
    return { model, prompt, size, n: 1 };
  }
  globalThis.HexiGridCreationRoutes = Object.freeze({ route, standaloneRoute, intent, kindFor, mediaOnly, imageSizes,
    readCatalog, catalogKinds, savedKinds, mediaModels, modelKind, isOpenCodeApi, checkChatModel,
    googleRequest, googleOutput, imageRequest });
})();
