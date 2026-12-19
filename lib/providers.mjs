import '../public/creation-routes.js';
import { readMediaBody, decodeMedia, identifyOutput } from './media-output.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { withAccountRecovery } from '../public/oauth-sessions.mjs';
import { CHATGPT_PLAN_STYLE, completeWithChatGPTPlan, readChatGPTPlanModels } from '../public/chatgpt-plan.mjs';
import { safeReportedModel } from './provider-model-identity.mjs';
import { GROK_OAUTH_STYLE, grokModels, grokRateLimitError } from '../public/grok-oauth.mjs';
import { HF_OAUTH_STYLE, huggingFaceModels } from '../public/huggingface-oauth.mjs';
import { providerReasoningFields } from '../public/provider-reasoning.mjs';
import { isAccountQuotaCode, isModelQuotaError, modelAttemptLimit, providerQuotaTiming } from './model-quota.mjs';

export function validateProvider(input, { requireApiKey = true, maxModels = 200 } = {}) {
  const name = String(input.name || '').trim().slice(0,80);
  if (!name) throw new Error('Give the provider a name.');
  let url;
  try { url = new URL(input.baseUrl); } catch { throw new Error('Enter a valid API base URL.'); }
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('Use HTTPS for remote providers, or HTTP for a model on this computer.');
  if (url.username || url.password || /[?#]/.test(url.href)) throw new Error('Use a provider base address without credentials, query parameters or a fragment.');
  if (requireApiKey && requiresProviderKey(url) && !String(input.apiKey || '').trim()) throw new Error('Paste this service’s API key before connecting. Its public model list does not verify chat access.');
  const modelIds = [...new Set(String(input.models || '').split(/[\n,]/).map(x=>x.trim()).filter(Boolean))];
  if (modelIds.length > maxModels || modelIds.some(x=>x.length > 240)) throw new Error(`Enter no more than ${maxModels} model IDs.`);
  const apiStyle = ['openai-chat', 'openai-responses', 'anthropic', 'google-gemini'].includes(input.apiStyle) ? input.apiStyle : 'openai-chat';
  const maxOutputTokens = input.maxOutputTokens;
  if (maxOutputTokens !== undefined && (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 32768)) throw new Error('Output token limit must be an integer from 1 to 32768.');
  const maxInputTokens = input.maxInputTokens;
  if (maxInputTokens !== undefined && (!Number.isSafeInteger(maxInputTokens) || maxInputTokens < 1 || maxInputTokens > 1000000)) throw new Error('Input-context token limit must be an integer from 1 to 1000000.');
  return { name, baseUrl: url.href.replace(/\/$/, ''), modelIds, apiStyle, ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }), ...(maxInputTokens === undefined ? {} : { maxInputTokens }), local: loopback, enabled: true };
}

function estimateTextTokens(value) {
  return Math.ceil(String(value || '').length / 4);
}

function inputContextLimitError(message) {
  return Object.assign(new Error(message), { code: 'PROVIDER_INPUT_CONTEXT_LIMIT' });
}

export function enforceInputContextLimit(provider, prompt) {
  if (provider.maxInputTokens === undefined) return;
  if (!Number.isSafeInteger(provider.maxInputTokens) || provider.maxInputTokens < 1 || provider.maxInputTokens > 1000000) {
    throw new Error('Input-context token limit must be an integer from 1 to 1000000.');
  }
  if (typeof prompt === 'object' && prompt) {
    const vision = providerVision(prompt);
    if (vision) throw inputContextLimitError('The configured input-context token limit cannot be checked for image input with the available text-only estimate. Remove the image or clear this provider’s input-context limit.');
  }
  const estimated = estimateTextTokens(prompt);
  if (estimated > provider.maxInputTokens) {
    throw inputContextLimitError(`Request exceeds this provider’s input-context limit (estimated ${estimated} tokens; limit ${provider.maxInputTokens}). Shorten the prompt or raise the configured limit.`);
  }
}

function combinedSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : (signal || timeout);
}

export function requiresProviderKey(value) {
  const url = value instanceof URL ? value : new URL(value);
  return ['opencode.ai', 'api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'router.huggingface.co', 'api.deepseek.com', 'api.z.ai', 'api.x.ai'].includes(url.hostname.toLowerCase());
}

export function normalizeVisionInput(value) {
  if (!value) return null;
  const source = typeof value === 'string' ? value : value.imageDataUrl;
  const text = typeof value === 'object' ? String(value.text || '').trim() : '';
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(source || ''));
  if (!match) throw new Error('The attached frame must be a PNG, JPEG, or WebP image.');
  const estimatedBytes = Math.floor(match[2].length * 3 / 4);
  if (estimatedBytes < 1 || estimatedBytes > 1536 * 1024) throw new Error('The attached frame must be smaller than 1.5 MB.');
  return { text, imageDataUrl: source, mimeType: match[1], base64: match[2] };
}

function providerVision(prompt) {
  if (!prompt || typeof prompt !== 'object') return null;
  const urls = prompt.imageDataUrls ?? [prompt.imageDataUrl];
  if (!Array.isArray(urls) || !urls.length || urls.length > 8) throw new Error('Attach one to eight images.');
  return { text: String(prompt.text || '').trim(), images: urls.map(imageDataUrl => normalizeVisionInput({ imageDataUrl })) };
}

function responsesInput(vision, text) {
  return vision ? [{ role: 'user', content: [{ type: 'input_text', text: vision.text },
    ...vision.images.map(image => ({ type: 'input_image', image_url: image.imageDataUrl }))] }] : text;
}

export function requestForProvider(provider, secret, model, prompt, reasoningEffort) {
  const style = provider.apiStyle || 'openai-chat';
  const vision = providerVision(prompt);
  const text = vision ? vision.text : String(prompt || '');
  const common = { 'content-type': 'application/json' };
  if (style === 'anthropic') return {
    url: `${provider.baseUrl}/messages`,
    headers: { ...common, ...(secret ? { 'x-api-key': secret } : {}), 'anthropic-version': '2023-06-01' },
    body: { model, max_tokens: provider.maxOutputTokens ?? 4096, messages: [{ role: 'user', content: vision ? [{ type: 'text', text },
      ...vision.images.map(image => ({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.base64 } }))] : text }] }
  };
  if (style === 'google-gemini') return {
    url: `${provider.baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
    headers: { ...common, ...(secret ? { 'x-goog-api-key': secret } : {}) },
    body: { contents: [{ role: 'user', parts: [{ text },
      ...(vision?.images || []).map(image => ({ inlineData: { mimeType: image.mimeType, data: image.base64 } }))] }], generationConfig: { maxOutputTokens: provider.maxOutputTokens ?? 4096 } }
  };
  if (style === 'openai-responses' || style === GROK_OAUTH_STYLE) return {
    url: `${provider.baseUrl}/responses`,
    headers: { ...common, ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
    body: { model, input: responsesInput(vision, text), ...(style === GROK_OAUTH_STYLE ? { store: false } : {}),
      ...providerReasoningFields(provider, model, reasoningEffort), ...(provider.maxOutputTokens === undefined ? {} : { max_output_tokens: provider.maxOutputTokens }) }
  };
  return {
    url: `${provider.baseUrl}/chat/completions`,
    headers: { ...common, ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
    body: { model, messages: [{ role: 'user', content: vision ? [{ type: 'text', text },
      ...vision.images.map(image => ({ type: 'image_url', image_url: { url: image.imageDataUrl } }))] : text }], stream: false,
      ...providerReasoningFields(provider, model, reasoningEffort), ...(provider.maxOutputTokens === undefined ? {} : { max_tokens: provider.maxOutputTokens }) }
  };
}

const tokenCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function responseTokens(provider, body) {
  const style = provider.apiStyle;
  if (style === 'google-gemini') return {
    inputTokens: tokenCount(body?.usageMetadata?.promptTokenCount),
    outputTokens: tokenCount(body?.usageMetadata?.candidatesTokenCount)
  };
  const usage = body?.usage;
  return ['anthropic', 'openai-responses', GROK_OAUTH_STYLE].includes(style)
    ? { inputTokens: tokenCount(usage?.input_tokens), outputTokens: tokenCount(usage?.output_tokens) }
    : { inputTokens: tokenCount(usage?.prompt_tokens), outputTokens: tokenCount(usage?.completion_tokens) };
}

// Only allow counts and the disposition of the request into the local ledger.
// A refusal before generation does not spend a reservation. For a lost reply,
// keep any reported counts and hold the unreported portion of a bounded call.
export function failedAttemptUsage(failure, reservation = null) {
  const inputTokens = tokenCount(failure?.inputTokens);
  const outputTokens = tokenCount(failure?.outputTokens);
  const rejected = failure?.rejectedBeforeGeneration === true && !outputTokens;
  const reported = inputTokens !== null && outputTokens !== null;
  const held = !rejected && !reported && reservation;
  return {
    attemptStatus: rejected ? 'rejected' : 'failed',
    inputTokens: inputTokens ?? held?.inputTokens ?? null,
    outputTokens: outputTokens ?? held?.outputTokenLimit ?? null,
    estimated: reported ? false : held ? true : null,
    ...(!reported && !rejected && { unconfirmed: true }),
    elapsedMs: failure?.elapsedMs
  };
}

function parseProviderResponse(provider, body) {
  const style = provider.apiStyle || 'openai-chat';
  const tokens = responseTokens(provider, body);
  const list = value => Array.isArray(value) ? value : [];
  const unfinished = status => status !== undefined && status !== 'completed';
  if (!body || body.error || body.incomplete_details || unfinished(body.status) || hasToolOutput(body)) {
    return { ...tokens, incomplete: true, outputLimitReached: body?.incomplete_details?.reason === 'max_output_tokens' };
  }
  if (style === 'anthropic') return {
    content: list(body.content).filter(item => item?.type === 'text' && typeof item.text === 'string').map(item => item.text).join('\n'),
    incomplete: body.stop_reason !== undefined && !['end_turn', 'stop_sequence'].includes(body.stop_reason),
    outputLimitReached: body.stop_reason === 'max_tokens',
    ...tokens
  };
  if (style === 'google-gemini') return {
    content: list(body.candidates?.[0]?.content?.parts).filter(item => !item?.thought && typeof item?.text === 'string').map(item => item.text).join('\n'),
    incomplete: !Array.isArray(body.candidates) || ![undefined, 'STOP'].includes(body.candidates[0]?.finishReason),
    outputLimitReached: body.candidates?.[0]?.finishReason === 'MAX_TOKENS',
    ...tokens
  };
  if (style === 'openai-responses' || style === GROK_OAUTH_STYLE) return {
    content: typeof body.output_text === 'string' ? body.output_text : list(body.output).flatMap(item => list(item?.content)).filter(item => item?.type === 'output_text' && typeof item.text === 'string').map(item => item.text).join('\n'),
    incomplete: body.output !== undefined && (!Array.isArray(body.output) || body.output.some(item => !item || unfinished(item.status))),
    ...tokens
  };
  const choice = list(body.choices)[0];
  return { content: choice?.message?.content, incomplete: choice?.finish_reason !== undefined && choice.finish_reason !== 'stop',
    outputLimitReached: choice?.finish_reason === 'length', ...tokens };
}

function reportFailure(observer, error, startedAt, terminal = true) {
  return observer?.({
    inputTokens: tokenCount(error?.inputTokens), outputTokens: tokenCount(error?.outputTokens),
    rejectedBeforeGeneration: error?.rejectedBeforeGeneration === true,
    noModelFallback: error?.noModelFallback === true,
    // An intermediate 429 is still metered, but a successful retry must not
    // leave a cooldown behind when the engine reloads the usage ledger.
    modelLimit: terminal ? modelAttemptLimit(error) : null,
    elapsedMs: Date.now() - startedAt
  });
}

function hasToolOutput(body) {
  const some = (list, check) => Array.isArray(list) && list.some(check);
  return some(body?.choices, choice => choice?.message?.tool_calls?.length || choice?.message?.function_call) ||
    some(body?.output, item => typeof item?.type === 'string' && item.type.endsWith('_call')) ||
    some(body?.content, item => item?.type === 'tool_use' || item?.type === 'server_tool_use') ||
    some(body?.candidates, candidate => some(candidate?.content?.parts, part => part?.functionCall));
}

export async function completeWithProvider(provider, secret, model, prompt, options = {}) {
  if (typeof secret?.recover === 'function') {
    return withAccountRecovery({ ...secret, signal: options.signal, check: options.beforeRetry },
      token => completeRequest(provider, token, model, prompt, {
        ...options, beforeRetry: async () => {
          await options.beforeRetry();
          secret.assertCurrent();
        }
      }));
  }
  return completeRequest(provider, secret, model, prompt, options);
}

async function completeRequest(provider, secret, model, prompt, { fetcher = fetch, signal, sleep = (ms, abortSignal) => delay(ms, undefined, { signal: abortSignal }), maxAttempts = 3, maxOutputTokens, beforeRetry, reasoningEffort, fallbackAvailable = false, onAttemptFailure }) {
  enforceInputContextLimit(provider, prompt);
  if (maxOutputTokens !== undefined && (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 32768)) {
    throw new Error('Per-request output token limit must be an integer from 1 to 32768.');
  }
  const effectiveProvider = maxOutputTokens === undefined ? provider : { ...provider, maxOutputTokens };
  if (effectiveProvider.apiStyle === CHATGPT_PLAN_STYLE) {
    const input = responsesInput(providerVision(prompt), String(prompt || ''));
    let startedAt;
    try {
      return await completeWithChatGPTPlan(secret, { model, input, maxOutputTokens: effectiveProvider.maxOutputTokens, signal,
        fetcher: (...args) => { startedAt = Date.now(); return fetcher(...args); } });
    } catch (error) {
      if (isModelQuotaError(error)) Object.assign(error, providerQuotaTiming(error));
      if (startedAt !== undefined) await reportFailure(onAttemptFailure, error, startedAt, !signal?.aborted);
      throw error;
    }
  }
  const request = requestForProvider(effectiveProvider, secret, model, prompt, reasoningEffort);
  const attempts = Math.max(1, Math.floor(Number(maxAttempts) || 1));
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (attempt > 1 && beforeRetry) await beforeRetry();
    if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
    let response;
    let retryable = false;
    const startedAt = Date.now();
    try {
      response = await fetcher(request.url, {
        method: 'POST', redirect: 'error', signal: combinedSignal(signal, 120000),
        headers: request.headers,
        body: JSON.stringify(request.body)
      });
      if (!response.ok) {
        if (effectiveProvider.apiStyle === 'google-gemini' && response.status === 404) {
          throw Object.assign(new Error('Gemini could not find this model for chat. Refresh models in the Gemini connection and choose a current model.'),
            { rejectedBeforeGeneration: true });
        }
        // Error bodies are untrusted. Read only a bounded amount and never
        // surface the raw payload or its diagnostic message.
        let body;
        try { body = JSON.parse(await readMediaBody(response, 256 * 1024)); } catch {}
        const grokLimit = response.status === 429 && new URL(request.url).origin === 'https://api.x.ai'
          ? grokRateLimitError(response.status, body) : null;
        const error = grokLimit || new Error(response.status === 401 || response.status === 403 ? 'Provider rejected the key or model permission.' : `Provider request failed (${response.status}).`);
        Object.assign(error, responseTokens(provider, body));
        if ([401, 403, 429].includes(response.status)) error.rejectedBeforeGeneration = true;
        if (error.outputTokens > 0 || body?.output_text?.length || body?.output?.length ||
            body?.choices?.length || body?.candidates?.length || body?.content?.length) {
          error.noModelFallback = true;
          error.rejectedBeforeGeneration = false;
        } else if (attempt === 1 && response.status === 401 && [GROK_OAUTH_STYLE, HF_OAUTH_STYLE].includes(provider.apiStyle)) {
          error.message = 'The provider rejected this session. Reconnect the account in Connections.';
          Object.assign(error, { code: 'OAUTH_ACCESS_REJECTED', status: 401 });
        }
        if (response.status === 429) {
          error.code ||= 'PROVIDER_RATE_LIMITED';
          if (isAccountQuotaCode(body?.error?.code) || isAccountQuotaCode(body?.error?.type)) error.accountLimited = true;
          Object.assign(error, providerQuotaTiming({ error: body?.error, retryAfter: response.headers?.get?.('retry-after') }));
          // Hand an explicit wait back to task recovery instead of retrying in 250ms.
          if (fallbackAvailable || error.retryAt || error.resetAt || error.accountLimited || error.code === 'PROVIDER_MODEL_NO_QUOTA') throw error;
        }
        retryable = !error.noModelFallback && (response.status === 429 || response.status >= 500);
        throw error;
      }
      const body = await response.json().catch(() => { throw Object.assign(new Error('Provider returned an unreadable response.'), { noModelFallback: true }); });
      const parsed = parseProviderResponse(provider, body);
      const content = parsed.content;
      if (parsed.incomplete || typeof content !== 'string' || !content.trim()) {
        const message = parsed.outputLimitReached
          ? 'This model reached its output-token limit before completing the answer. Increase the maximum output tokens in its connection settings, then try again.'
          : parsed.incomplete ? 'Provider did not complete the text reply. Review any partial work before retrying.'
          : 'Provider returned no text. Check that this model supports text chat and review its output-token settings.';
        throw Object.assign(new Error(message), { inputTokens: parsed.inputTokens, outputTokens: parsed.outputTokens,
          noModelFallback: true });
      }
      const reportedModel = safeReportedModel(provider.apiStyle === 'google-gemini' ? body.modelVersion : body.model, secret);
      return { content, inputTokens: parsed.inputTokens, outputTokens: parsed.outputTokens, ...(reportedModel && { reportedModel }) };
    } catch (error) {
      const stop = signal?.aborted || error?.name === 'AbortError' || error?.noModelFallback ||
        error?.outputTokens > 0 || (response && !retryable);
      await reportFailure(onAttemptFailure, error, startedAt, !signal?.aborted && (stop || attempt === attempts));
      if (stop) throw error;
      if (attempt === attempts) {
        if (error.code === 'PROVIDER_RATE_LIMITED' || error.message?.startsWith('Provider request failed')) throw error;
        throw new Error('The provider could not be reached. Check its address and connection.');
      }
    }
    if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
    await sleep(Math.min(2000, 250 * (2 ** (attempt - 1))), signal);
  }
}

export async function testProviderConnection(provider, secret, { fetcher = fetch } = {}) {
  if (provider.apiStyle === HF_OAUTH_STYLE) {
    const modelMeta = await huggingFaceModels(secret, fetcher, provider.modelIds);
    return { ok: true, status: 200, models: modelMeta.map(model => model.id), modelMeta, message: 'Hugging Face model list updated.' };
  }
  if (provider.apiStyle === GROK_OAUTH_STYLE) {
    const modelMeta = await grokModels(secret, fetcher);
    return { ok: true, status: 200, models: modelMeta.map(model => model.id), modelMeta, message: 'Grok model list updated.' };
  }
  if (provider.apiStyle === CHATGPT_PLAN_STYLE) {
    const modelMeta = await readChatGPTPlanModels(secret, fetcher);
    return { ok: true, status: 200, models: modelMeta.map(model => model.id), modelMeta, message: 'ChatGPT model list updated.' };
  }
  const style = provider.apiStyle || 'openai-chat';
  const headers = style === 'anthropic'
    ? { ...(secret ? { 'x-api-key': secret } : {}), 'anthropic-version': '2023-06-01' }
    : style === 'google-gemini'
      ? { ...(secret ? { 'x-goog-api-key': secret } : {}) }
      : { ...(secret ? { authorization: `Bearer ${secret}` } : {}) };
  const response = await fetcher(`${provider.baseUrl}/models`, { headers, redirect: 'error', signal: AbortSignal.timeout(15000) }).catch(() => { throw new Error('Cannot reach the provider. Check the address and that the model service is running.'); });
  if (!response.ok && ![404, 405].includes(response.status)) throw new Error(response.status === 401 || response.status === 403 ? 'Provider rejected the saved key.' : `Provider returned HTTP ${response.status}.`);
  let models = [];
  let catalogReported = false;
  if (response.ok) {
    const body = await response.json().catch(() => ({}));
    const values = provider.apiStyle === 'google-gemini' ? body?.models : body?.data;
    if (Array.isArray(values)) {
      const chatModels = style === 'google-gemini' ? values.filter(item =>
        !Array.isArray(item?.supportedGenerationMethods) || item.supportedGenerationMethods.includes('generateContent') ||
        globalThis.HexiGridCreationRoutes.kindFor(String(item?.name || item?.id || '').replace(/^models\//,''))) : values;
      models = [...new Set(chatModels.map((item) => String(item?.id || item?.name || '').replace(/^models\//, '').trim()).filter((model) => /^[^\s]{1,240}$/.test(model)))].slice(0, 200);
      catalogReported = chatModels.length === 0 || models.length > 0;
    }
  }
  return { ok: true, status: response.status, models, catalogReported, message: response.ok ? (catalogReported ? `Provider reported ${models.length} model${models.length === 1 ? '' : 's'}.` : 'Provider did not report a readable model list. Saved choices were kept.') : 'This API does not expose a model-list endpoint. Saved choices were kept.' };
}

export async function generateImageWithProvider(provider, secret, model, prompt, { size = '1024x1024', fetcher = fetch, signal } = {}) {
  if (!/^\d{3,4}x\d{3,4}$/.test(size)) throw new Error('Choose a supported image size.');
  const response = await fetcher(`${provider.baseUrl}/images/generations`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(300000),signal].filter(Boolean)),
    headers: { 'content-type': 'application/json', ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
    body: JSON.stringify({ model, prompt, size, n: 1, ...(provider.baseUrl === 'https://api.openai.com/v1' && /^gpt-image-/.test(model) ? {} : { response_format: 'b64_json' }) })
  }).catch(() => { throw new Error('The image provider could not be reached.'); });
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? 'Image provider rejected the key or model permission.' : `Image generation failed (${response.status}).`);
  const raw = await readMediaBody(response, 92 * 1024 * 1024);
  let body;
  try { body = JSON.parse(raw.toString('utf8')); }
  catch { throw new Error('Image provider returned an unreadable response.'); }
  const item = body.data?.[0];
  function result(bytes) {
    const [mimeType,extension] = identifyOutput(bytes,'image');
    return {bytes,mimeType,extension,revisedPrompt:typeof item.revised_prompt === 'string' ? item.revised_prompt : ''};
  }
  if (typeof item?.b64_json === 'string' && item.b64_json.length) return result(decodeMedia(item.b64_json));
  if (typeof item?.url === 'string') {
    let url; try { url = new URL(item.url); } catch { throw new Error('Image provider returned an invalid result address.'); }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('Image provider returned an insecure result address.');
    const image = await fetcher(url, { redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(120000),signal].filter(Boolean)) }).catch(() => { throw new Error('The generated image could not be downloaded.'); });
    if (!image.ok) throw new Error('The generated image could not be downloaded safely.');
    return result(await readMediaBody(image,20 * 1024 * 1024));
  }
  throw new Error('Image provider returned no image.');
}
