// Provider endpoints adapted from the former guest Media Hub.
// API references are recorded in the frontend wiring audit.
export const MEDIA_METADATA_PROVIDERS = Object.freeze({
  musicbrainz: 'MusicBrainz and Cover Art Archive',
  tvmaze: 'TVmaze',
  wikipedia: 'Wikipedia',
});

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
let nextMusicBrainzSearch = 0;

function text(value, limit = 180) {
  return typeof value === 'string' ? value.trim().slice(0, limit) : '';
}

function summary(value) {
  return text(String(value || '').replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|amp|quot|lt|gt);/g, entity => ({
    '&nbsp;': ' ', '&amp;': '&', '&quot;': '"', '&lt;': '<', '&gt;': '>',
  })[entity]).replace(/\s+/g, ' '), 600);
}

function httpsUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password) return url;
  } catch { /* A result can omit its URL. */ }
  return null;
}

function artworkUrl(value) {
  const url = httpsUrl(value);
  if (!url) return null;
  if (['static.tvmaze.com', 'upload.wikimedia.org', 'coverartarchive.org', 'archive.org'].includes(url.hostname)
    || url.hostname.endsWith('.archive.org')) return url;
  return null;
}

async function boundedBody(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The provider returned an empty response.');
  const chunks = [];
  let length = 0;
  try {
    if (Number(response.headers.get('content-length')) > limit) throw new Error('The provider response is too large.');
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw new Error('The provider response is too large.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return new Blob(chunks);
}

function statusError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

async function jsonFromProvider(url, { signal, host = false } = {}) {
  const headers = { Accept: 'application/json' };
  if (host) headers['User-Agent'] = 'HexiGrid/0.0.1 (media metadata; https://hexigrid.app)';
  else if (url.origin === 'https://en.wikipedia.org') headers['Api-User-Agent'] = 'HexiGrid/0.0.1 (media metadata; https://hexigrid.app)';
  const response = await fetch(url, { headers, signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404) throw statusError('No matching entry exists at this provider.', 404);
    if (response.status === 429) throw statusError('The provider is busy. Wait a moment and try again.', 429);
    throw statusError('The provider is currently unavailable. Try again or choose a different provider.', 502);
  }
  const data = JSON.parse(await (await boundedBody(response, 1024 * 1024)).text());
  if (data?.error) throw statusError('The provider could not complete this lookup.', 502);
  return data;
}

function urlWithParams(base, params) {
  const url = new URL(base);
  url.search = new URLSearchParams(params).toString();
  return url;
}

export async function lookupMediaMetadata({ provider, query, showId, season, episode } = {}, options = {}) {
  const timeout = AbortSignal.timeout(8_000);
  const request = { ...options, signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout };
  if (provider === 'tvmaze' && showId !== undefined) {
    if (![showId, season, episode].every(value => Number.isSafeInteger(value) && value > 0 && value <= 10_000_000)) {
      throw statusError('Enter a valid season and episode number.');
    }
    const url = urlWithParams(`https://api.tvmaze.com/shows/${showId}/episodebynumber`, { season, number: episode });
    const entry = await jsonFromProvider(url, request);
    return { episode: { season, number: episode, title: text(entry.name), summary: summary(entry.summary) } };
  }
  const title = text(query, 160);
  if (!title) throw statusError('Enter a title to search.');
  let matches;
  if (provider === 'tvmaze') {
    const shows = await jsonFromProvider(urlWithParams('https://api.tvmaze.com/search/shows', { q: title }), request);
    matches = shows.slice(0, 5).flatMap(({ show }) => show?.id && show?.name ? [{
      id: show.id, title: text(show.name), year: text(show.premiered, 4), summary: summary(show.summary),
      image: artworkUrl(show.image?.medium)?.href || '', source: httpsUrl(String(show.url || '').replace(/^http:\/\//, 'https://'))?.href || '',
    }] : []);
  } else if (provider === 'musicbrainz') {
    if (!options.host) throw statusError('MusicBrainz lookup is available when connected to a HexiGrid host.');
    if (Date.now() < nextMusicBrainzSearch) throw statusError('Wait a moment before searching MusicBrainz again.', 429);
    nextMusicBrainzSearch = Date.now() + 1000;
    const data = await jsonFromProvider(urlWithParams('https://musicbrainz.org/ws/2/release/', { query: title, fmt: 'json', limit: 5 }), request);
    matches = (data.releases || []).slice(0, 5).flatMap(row => UUID.test(row.id) ? [{
      id: row.id, title: text(row.title), album: text(row.title), year: text(row.date, 4),
      artist: text((row['artist-credit'] || []).map(item => `${item.name || item.artist?.name || ''}${item.joinphrase || ''}`).join('')),
      image: `https://coverartarchive.org/release/${row.id}/front-250`,
      source: `https://musicbrainz.org/release/${row.id}`,
    }] : []);
  } else if (provider === 'wikipedia') {
    const params = { action: 'query', generator: 'search', gsrsearch: title, gsrnamespace: 0, gsrlimit: 5,
      prop: 'extracts|pageimages|info', exintro: 1, explaintext: 1, exlimit: 5,
      pithumbsize: 512, inprop: 'url', format: 'json', formatversion: 2, origin: '*' };
    const data = await jsonFromProvider(urlWithParams('https://en.wikipedia.org/w/api.php', params), request);
    matches = (data.query?.pages || []).sort((a, b) => a.index - b.index).map(row => ({
      id: row.pageid, title: text(row.title), summary: summary(row.extract),
      image: artworkUrl(row.thumbnail?.source)?.href || '', source: httpsUrl(row.fullurl)?.href || '',
    }));
  } else throw statusError('Choose a metadata provider.');
  return { matches };
}

export async function downloadMetadataArtwork(value, { host = false, signal } = {}) {
  let url = artworkUrl(value);
  if (!url) throw statusError('This provider did not supply a supported image.');
  const timeout = AbortSignal.timeout(8_000);
  signal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  for (let redirects = 0; redirects <= 4; redirects++) {
    const response = await fetch(url, { signal, redirect: host ? 'manual' : 'error', credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (host && [301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || !(url = artworkUrl(new URL(location, url).href))) break;
      continue;
    }
    const type = response.headers.get('content-type')?.split(';', 1)[0];
    if (!response.ok || !IMAGE_TYPES.has(type)) {
      await response.body?.cancel();
      throw statusError('No supported cover image is available.', 404);
    }
    const image = await boundedBody(response, 8 * 1024 * 1024);
    return image.slice(0, image.size, type);
  }
  throw statusError('The provider’s artwork could not be downloaded.', 502);
}
