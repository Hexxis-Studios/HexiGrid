import { enforceInputContextLimit, generateImageWithProvider } from './providers.mjs';
import '../public/creation-routes.js';
import { xaiCreation } from '../public/xai-creation.mjs';

import { readMediaBody, decodeMedia, identifyOutput } from './media-output.mjs';
export { identifyOutput };
async function googleContent(provider, secret, model, prompt, kind, signal, size) {
  const response = await fetch(provider.baseUrl + '/interactions', {
    method: 'POST', redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(600_000),signal].filter(Boolean)),
    headers: { 'x-goog-api-key': secret, 'content-type': 'application/json' },
    body: JSON.stringify({ model, input: prompt, store: false,
      ...(kind === 'image' && size ? { response_format: { type:'image', aspect_ratio:size } } : {}) })
  });
  if (!response.ok) throw new Error('Google could not generate this ' + kind + ' (HTTP ' + response.status + '). Check model access and billing in AI Studio.');
  const payload = JSON.parse((await readMediaBody(response,92 * 1024 * 1024)).toString('utf8'));
  const part = payload.steps?.filter(step => step.type === 'model_output')
    .flatMap(step => step.content || []).find(item => item.type === (kind === 'music' ? 'audio' : kind) && item.data);
  if (!part) throw new Error('Google did not return a playable ' + kind + ' file.');
  return { bytes: decodeMedia(part.data), inputTokens: payload.usage?.total_input_tokens,
    outputTokens: payload.usage?.total_output_tokens };
}

export async function generateCreation(provider, secret, {model, prompt, kind, size, signal}) {
  signal?.throwIfAborted();
  enforceInputContextLimit(provider, prompt);
  if (provider.maxOutputTokens != null) throw new Error('This tool cannot enforce the configured output token limit.');
  const route = globalThis.HexiGridCreationRoutes.route(provider, model, kind);
  let output;
  if (route === 'google') output = await googleContent(provider, secret, model, prompt, kind, signal, size);
  else if (route === 'xai') {
    if (!secret) throw new Error('Reconnect the xAI API key.');
    const result = await xaiCreation({model, prompt, kind, size, signal,
      async request(path, body, active) {
        const response = await fetch(provider.baseUrl + path, {
          method: body ? 'POST' : 'GET', signal: active, redirect: 'error',
          headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' },
          body: JSON.stringify(body)
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error('xAI could not complete this ' + kind + ' (HTTP ' + response.status + '). Check model access and API credits.');
        }
        return JSON.parse((await readMediaBody(response, (kind === 'image' ? 92 : 1) * 1024 * 1024)).toString('utf8'));
      },
      async download(url, active) {
        const response = await fetch(url, { redirect: 'error', signal: active });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error('xAI generated the file but the download failed. Provider usage may apply.');
        }
        return readMediaBody(response,64 * 1024 * 1024);
      }
    });
    output = { bytes: result.base64 ? decodeMedia(result.base64) : result.bytes };
  }
  else if (route === 'images') return generateImageWithProvider(provider, secret, model, prompt, {size,signal});
  else throw new Error('No matching generation tool is connected.');
  const [mimeType, extension] = identifyOutput(output.bytes, kind);
  return { ...output, mimeType, extension };
}
