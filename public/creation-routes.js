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
  function mediaOnly(provider, model) {
    return (provider.baseUrl === xaiApi && Boolean(imagineKind(model))) ||
      (provider.apiStyle === 'google-gemini' && !imagineKind(model) && Boolean(kindFor(model))) ||
      (provider.baseUrl === 'https://api.openai.com/v1' && kindFor(model) === 'image');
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
  globalThis.HexiGridCreationRoutes = Object.freeze({ route, intent, kindFor, mediaOnly, imageSizes });
})();
