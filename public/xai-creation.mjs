// Keep authenticated API calls separate from downloads of temporary media URLs.
function waitForPoll(signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 3000);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export async function xaiCreation({ model, prompt, kind, size, signal, request, download, useUrls = false }) {
  const timeout = AbortSignal.timeout(600000);
  const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
  active.throwIfAborted();
  let media;
  if (kind === 'image') {
    const result = await request('/images/generations', { model, prompt, n: 1,
      response_format: useUrls ? 'url' : 'b64_json', ...(size && { aspect_ratio: size }) }, active);
    media = result?.data?.[0];
  } else if (kind === 'video') {
    const job = await request('/videos/generations', { model, prompt }, active);
    if (!/^[a-zA-Z0-9_-]{1,200}$/.test(job?.request_id || '')) throw new Error('xAI did not confirm the video request.');
    for (;;) {
      await waitForPoll(active);
      const result = await request('/videos/' + job.request_id, undefined, active);
      if (result.status === 'done') { media = result.video; break; }
      if (result.status !== 'pending' && result.status !== 'processing')
        throw new Error('xAI could not finish this video. No second request was sent.');
    }
  } else throw new Error('Choose an image or video model.');
  active.throwIfAborted();
  if (media?.respect_moderation === false) throw new Error('xAI declined this creation.');
  if (kind === 'image' && media?.b64_json) return { base64: media.b64_json };
  const url = URL.parse(media?.url);
  const host = kind === 'image' ? 'imgen.x.ai' : 'vidgen.x.ai';
  if (!url || url.origin !== 'https://' + host || url.username || url.password)
    throw new Error('xAI did not return a supported media link.');
  return { bytes: await download(url.href, active) };
}
