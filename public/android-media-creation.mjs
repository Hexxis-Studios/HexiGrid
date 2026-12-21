import { xaiCreation } from './xai-creation.mjs';
import { decodeWorkspaceMedia, updateVaultMedia } from './workspace-media.mjs';

export async function generateStandaloneMedia(body, job, { check, requireUnlocked, providerSecret, publicProvider, vault, addReceipt, failure }) {
  const { kind, model, providerId, size } = body;
  const prompt = typeof body.prompt === 'string' && body.prompt.trim();
  if (!prompt || prompt.length > 12000 || body.roomId || body.agentId || !body.requestId ||
      body.approved !== true || body.cost !== 'api') failure(400, 'Confirm the API cost and description in Image generator.');
  window.HexiGridAndroidContent?.check(prompt);
  const original = requireUnlocked().providers.find(p => p.id === providerId);
  const routes = window.HexiGridCreationRoutes;
  const route = original && routes.standaloneRoute(publicProvider(original), model, kind);
  function authorize(state = requireUnlocked()) {
    check();
    job.controller.signal.throwIfAborted();
    const p = state.providers.find(item => item.id === providerId);
    if (!p || !route || p.baseUrl !== original.baseUrl || p.credentialRef !== original.credentialRef || p.secret !== original.secret ||
        routes.standaloneRoute(publicProvider(p), model, kind) !== route ||
        !window.HexiGridModelCostPolicy.providerAllowed(state.settings.modelPolicy, p) ||
        (size !== undefined && (kind !== 'image' || !routes.imageSizes(publicProvider(p), model).includes(size))))
      failure(403, 'Check your API connection, model and allowed models.');
    if (state.settings.tokenBudget7d || p.maxInputTokens != null || p.maxOutputTokens != null)
      failure(422, 'Media generation cannot enforce the configured token limits.');
  }
  authorize();
  const secret = await providerSecret(original);
  if (!secret) failure(403, 'Reconnect this account with its API key.');
  const send = (url, options) => window.HexiGridAndroidProviderHttp
    ? window.HexiGridAndroidProviderHttp.fetch(url, options)
    : fetch(url, { ...options, mode:'cors', credentials:'omit', redirect:'error', cache:'no-store', referrerPolicy:'no-referrer' });
  async function request(path, data, signal) {
    authorize();
    const key = route === 'google' ? { 'x-goog-api-key':secret } : { authorization:'Bearer ' + secret };
    const res = await send(original.baseUrl + path, { method:data ? 'POST':'GET', signal,
      headers:{ ...key, 'content-type':'application/json' }, body:JSON.stringify(data) });
    if (!res.ok) throw new Error('Generation failed (HTTP ' + res.status + '). Check API credits and model access.');
    return res.json();
  }
  async function generate() {
    const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(600000)]);
    if (route === 'google') {
      const payload = await request('/interactions', routes.googleRequest(model, prompt, kind, size), signal);
      return { base64: routes.googleOutput(payload, kind) };
    }
    if (route === 'images') {
      const payload = await request('/images/generations', routes.imageRequest(model, prompt, size), signal);
      const base64 = payload.data?.[0]?.b64_json;
      if (!base64) throw new Error('OpenAI did not return image data. Check the request before retrying.');
      return { base64 };
    }
    return xaiCreation({ model, prompt, kind, size, signal, useUrls:true, request,
      async download(url, active) {
        authorize();
        const res = await send(url, { audio:true, signal:active });
        if (!res.ok) throw new Error('xAI generated the file but the download failed. Provider charges may apply.');
        return new Uint8Array(await res.arrayBuffer());
      }
    });
  }
  const receipt = { action:'generate_' + kind, capability:'generate_media', risk:'high', source:'provider' };
  try {
    const result = await generate();
    authorize();
    const bytes = result.bytes || Uint8Array.from(atob(result.base64), c => c.charCodeAt(0));
    let data = result.base64;
    if (!data) {
      const chunks = [];
      for (let i=0; i<bytes.length; i+=24576) chunks.push(btoa(String.fromCharCode(...bytes.subarray(i,i+24576))));
      data = chunks.join('');
    }
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2,'0')).join('');
    const id = 'media-' + crypto.randomUUID(), key = kind + ':' + id;
    const mimeType = kind === 'video' ? 'video/mp4' : kind === 'music' ? (bytes[0] === 82 ? 'audio/wav' : 'audio/mpeg')
      : bytes[0] === 255 ? 'image/jpeg' : bytes[0] === 137 ? 'image/png' : 'image/webp';
    const after = { id, type:kind, mimeType, model, providerId, prompt, size:bytes.length, sha256, createdAt:new Date().toISOString() };
    const decoded = await decodeWorkspaceMedia(key, after, data);
    authorize();
    job.saving = true;
    await vault().writeProjection(state => {
      authorize(state);
      updateVaultMedia(state,[{key, before:null, after}],new Map([[key,decoded]]));
      addReceipt(state,{...receipt,detail:'Saved ' + kind + ' from ' + model + ' in Media.'});
      return state;
    }, authorize, undefined, { queueIfBusy: true });
    return {id};
  } catch (error) {
    check();
    await vault().writeProjection(state => {
      check();
      addReceipt(state,{...receipt,status:'failed',detail:'Media generation stopped or failed. API charges may apply.'});
      return state;
    });
    throw error;
  }
}
