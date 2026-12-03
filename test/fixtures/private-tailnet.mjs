import { TailnetLink } from '../../lib/tailnet-link.mjs';

// This preload runs only in an isolated test engine. Pairing uses the real
// invitation and signature handlers without starting Tailscale or dialing it.
TailnetLink.prototype.inspect = async () => ({ running: true, url: 'https://qa.example.ts.net' });
