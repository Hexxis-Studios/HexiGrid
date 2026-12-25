export class DestinationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function credentials(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.-]{12,1024}$/.test(value.trim())) {
    throw new DestinationError('Paste just the token from your account, without a prefix or spaces.');
  }
  return value.trim();
}

// The root and authentication scheme are never supplied by a message, model or saved URL.
export function destinationClient(kind, secret, guard = () => {}) {
  const github = kind === 'github';
  const token = credentials(secret);
  const name = github ? 'GitHub' : 'Discord';
  const root = github ? 'https://api.github.com' : 'https://discord.com/api/v10';
  return async (path, { method = 'GET', body, accept = [], signal, received } = {}) => {
    if (!/^\/[a-z]/i.test(path)) throw new DestinationError('Invalid connection request.');
    guard();
    const headers = { Authorization:(github ? 'Bearer ' : 'Bot ') + token, Accept:github ? 'application/vnd.github+json' : 'application/json' };
    if (body) headers['Content-Type'] = 'application/json';
    const timer = new AbortController();
    const timeout = setTimeout(() => timer.abort(), 30000);
    const cancel = () => timer.abort();
    if (signal?.aborted) cancel();
    signal?.addEventListener('abort', cancel, { once:true });
    let response, data;
    try {
      response = await fetch(root + path, {
        method, headers, body:body && JSON.stringify(body), redirect:'error', credentials:'omit',
        referrerPolicy:'no-referrer', cache:'no-store', signal:timer.signal
      });
      if (response.status !== 204) data = await response.json().catch(() => null);
    } catch {
      throw new DestinationError('Could not reach ' + name + '. Check your connection and try again.', 503);
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
    }
    guard();
    received?.(response);
    const status = response.status;
    if (!response.ok && !accept.includes(status)) {
      if (status === 429 || (status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
        const error = new DestinationError(name + ' is rate limiting requests. Try again shortly.', 429);
        error.retryAfter = Number(data?.retry_after ?? response.headers.get('retry-after'));
        throw error;
      }
      if (status === 401) throw new DestinationError(name + ' rejected the token. Reconnect with a current ' + (github ? 'repository' : 'bot') + ' token.', 401);
      if (status === 404 || status === 403) throw new DestinationError(github
        ? 'Check the repository, branch protections and Contents read and write permission on the selected repository.'
        : 'Invite the bot to that server and check its channel permissions.', 403);
      if (github && [409, 422].includes(status)) throw new DestinationError('GitHub declined the change. Check branch protection and review the latest files before publishing again.', 409);
      throw new DestinationError(name + ' could not complete this request (' + status + ').', 502);
    }
    if (response.ok && status !== 204 && data == null) throw new DestinationError(name + ' returned an incomplete response.', 502);
    return { data, status };
  };
}
