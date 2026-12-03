// Only expose provider sign-in links, never arbitrary output from a CLI.
export function harnessLoginChallenge(id, output) {
  const clean = String(output || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const links = clean.match(/https:\/\/[^\s<>"']+(?=\s)/g) || [];
  for (const link of links) {
    let url;
    try { url = new URL(link.replace(/[),.;]+$/, '')); } catch { continue; }
    if (url.username || url.password || url.port || url.hash) continue;
    const grok = id === 'grok' && ['accounts.x.ai', 'auth.x.ai'].includes(url.hostname)
      && /^\/oauth2\/(?:device(?:\/approve)?|authorize)\/?$/.test(url.pathname);
    const claude = id === 'claude-code' && ['claude.ai', 'console.anthropic.com'].includes(url.hostname)
      && /^\/oauth\/authorize\/?$/.test(url.pathname);
    if (!grok && !claude) continue;
    const printed = clean.match(/(?:user|verification|confirm this)\s+code(?: in your browser)?\s*:?\s*([A-Z0-9]{4,8}-[A-Z0-9]{4,8})\b/i)?.[1];
    const code = url.searchParams.get('user_code') || printed || '';
    return { url: url.href, code: /^[A-Z0-9]{4,8}-[A-Z0-9]{4,8}$/i.test(code) ? code : '' };
  }
  return null;
}
