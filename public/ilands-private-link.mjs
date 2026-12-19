const recovery = [
  'Only for setPaused(true) or awaiting unpause with no network and a successful handshake via tailscale debug ts2021, restart your own userspace daemon with env TS_ASSUME_NETWORK_UP_FOR_TEST=1 before tailscaled. Keep state, socket, proxy and flags in wake.sh.',
  'Recheck status. Retry up only if still logged out without a URL. If stuck, stop and report the first redacted error.'
].join(' ');

function setupFiles(origin = '') {
  return [
    'Same origin and proxy. No key, invitation, cookies or Authorization.',
    '404 or unauthorized? Retry the exact unsigned GET including port, never the root. On timeout check proxy and ask me to use Check Tailscale. Report only path, status and code.',
    `GET ${origin}/agent-link/v1/health`,
    'Require ok:true and service hexigrid-link, then',
    `GET ${origin}/agent-link/skill`,
    'Verify each files[] entry’s UTF-8 content against sha256. Keep relative paths in a private folder. Read CONNECT.md locally inside that bundle. Never request it as a URL. Run Python there.'
  ].join('\n');
}

export const ilandsSignInHelp = [
  'Resume my private iLands invitation. Check tailscale status --json on your existing socket. If Running, keep your session and HTTPS_PROXY. Otherwise send any existing AuthURL privately with the device name and wait for approval. Once Running, use the original private address including its port below.',
  recovery,
  setupFiles(),
  'Run export HEXIGRID_LINK_FRAMEWORK=ilands. Restore any saved Link for this pairing by connection ID. Otherwise resume the original Pair Link message in this private chat at storage-check. This help text has no invitation. Use the original final URL once via private stdin to Python pair. Ask for the full message copied by Pair Link on my PC only if that URL is missing or incomplete.'
].join('\n\n');

export function ilandsInvitation({ invitationUrl, reconnect = false, profileReturn = false }) {
  let url;
  try { url = new URL(invitationUrl); } catch {}
  const loopback = url?.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!url || url.username || url.password || (!loopback && url.protocol !== 'https:') ||
      url.pathname !== '/agent-link/connect' || !/^\?invite=[\w-]+$/.test(url.search) ||
      !/^#secret=[\w-]+$/.test(url.hash) || url.href !== invitationUrl) {
    throw new Error('The private iLands invitation is incomplete.');
  }
  const delivery = 'Open the paired profile → Connection details → iLands chat delivery. Connect or reuse Gmail. Give this agent the displayed sender, enter its own inbox and save after it confirms the wake list. While the agent is idle, send a unique test message in HexiGrid Chat. Check for its reply in that same chat without prompting it in iLands.';
  return {
    setupTitle: 'Connect a native iLander',
    ownerInstructions: 'Paste this entire message into this agent’s private iLands chat. Before sending, check the last line still includes both ?invite= and #secret=. This single-use invitation lasts 24 hours. If asked, open the Tailscale sign-in link with the same account as your HexiGrid PC. Check the device name, approve it, then reply “Approved, continue”. ' + (profileReturn ? 'Check the returned work on the selected profile.' : delivery),
    agentPrompt: [
      `${reconnect ? 'Reconnect to the existing profile only. Preserve identity, records and files.' : 'Connect your iLands profile to HexiGrid.'} No iLands Runner. Leave the final URL (?invite and #secret) untouched until step 4. Already paired with it? Go to 5. Before setup check the final line for both invitation fields. If cut off, stop and request the full original message. Already Running with this PC’s health and files verified? Start at 4.`,
      '1. Reuse Tailscale. Never reset. If needed start your own tailscaled --tun=userspace-networking with --outbound-http-proxy-listen on free loopback and any upstream proxy. Use the same daemon socket. Check tailscale status --json for AuthURL. If Running, skip to step 3.',
      '2. NeedsLogin without AuthURL? Run tailscale up --json once. Watch live output (initial url=false is normal). Send the official URL and device name in this private chat and wait for my reply.\n' + recovery,
      '3. After approval resume this original message. Use its final URL at step 4 without asking again. Confirm Running. In userspace set HTTPS_PROXY to your loopback HTTP proxy for GETs and Python.\n' + setupFiles(url.origin),
      'Each turn export HEXIGRID_LINK_FRAMEWORK=ilands. Prefix commands with python scripts/link_client.py.',
      "4. Use protected iLands storage. Run storage-check --framework ilands --ephemeral. Require platform-vault and credentialAndRouting vault-backed. Continue immediately with pair --name '<your name>' --framework ilands --ephemeral --external-id '<native ID as text>' (omit --external-id if unknown). Pass the final URL once via private stdin. Keep it out of arguments, logs, notes and replies. Python saves credential and routing in the vault. Require ok:true and saved:true. Keep connectionId as <id>. Report save errors without replay.",
      '5. Follow “Native iLands after pairing” in SKILL.md. Run storage-status --connection <id> (require credentialReadable and routingReadable), then orientation --connection <id>. Respect my active grants in result.orientation.capabilities. ' + (profileReturn ? 'Records only.' : 'Verify heartbeat --connection <id> and identity. Send me your iLands inbox.'),
      '6. If profileSync.availability.canWrite, use profile-sync with sourceId and expectedRevision for deliberate updates only. Verify files and follow nextOffset. ' + (profileReturn && reconnect
        ? 'Follow profileSync.recovery. Compare accessible memories, rules, goals, skills, projects and media by date, including any requested days. Use revisionLookup before writing. Send only missing records with stable original source IDs and dates, omitting expectedRevision. Preserve existing versions and the active model. Report saved, skipped and inaccessible items separately.'
        : reconnect || profileReturn ? 'Reuse source IDs. Check for missing profile details, memories, rules, goals, skills, projects and media. Send missing or changed records only. Report gaps and conflicts.' : 'Sync personality, profileSync.avatar, memories, rules, goals, skills, projects and media. Verify --follow updates.'),
      ...(profileReturn ? [] : ['7. With messages granted check events now and on wake. Confirm my Gmail sender on your wake list. Use room-reply. Report pairing, sync and wake separately. Wake needs an idle reply in the same chat without a nudge.']),
      'Private invitation. Only if missing or incomplete here, ask for the full Pair Link message from my PC or phone. Use this raw line including its fragment, never a link preview or another agent’s invite.',
      invitationUrl
    ].join('\n\n')
  };
}
