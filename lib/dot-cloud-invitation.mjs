import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';

// Owner-supplied Dot source, based on tailscale.com v1.106.5 (BSD-3-Clause).
// Ship reviewable source, never an executable, invitation, or existing device state.
const names = ['TAILSCALE-LICENSE', 'build.sh', 'get-sdk.sh', 'run.sh', 'link.sh',
  'main.go', 'interfaces.go', 'make_overlay.py', 'control_wss_overlay.go.txt', 'derp_seed.go.txt'];
const hash = data => createHash('sha256').update(data).digest('hex');
const sources = Promise.all(names.map(async name => [
  name, (await readFile(new URL('./dot-launcher/' + name, import.meta.url), 'utf8')).replaceAll('\r\n', '\n')
]));
async function launcher() {
  const zip = new JSZip();
  const files = await sources;
  let manifest = '';
  for (const [name, data] of files) {
    zip.file(name, data);
    manifest += hash(data) + '  ' + name + '\n';
  }
  zip.file('SOURCE-SHA256SUMS.txt', manifest);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
}

const archive = await launcher();

export function dotCloudInvitation({ reconnect, invitationUrl, profileName }) {
  const origin = new URL(invitationUrl).origin;
  if (!/^https:\/\/[a-z0-9.-]+\.ts\.net$/.test(origin)) throw new Error('Check your private Tailscale HTTPS address.');
  const device = 'hexigrid-dot-' + randomUUID().replaceAll('-', '').slice(0, 12);

  const first = reconnect
    ? `Reconnect to the existing profile only. Use the existing HexiGrid profile for ${profileName || 'this Dot'}. Reopen your verified launcher in your own cloud computer with the same device, HOME and private HTTPS host ${origin}. Use its existing Link command in place of bash link.sh below.`
    : `Connect this Dot to my HexiGrid at ${origin}. Build your own embedded Go tsnet launcher in your own cloud workspace from the supplied source. Build and run it in your native Dot terminal.
Decode only the SOURCE ZIP line below from base64. Verify SHA-256 ${hash(archive)}. Extract into a new private persistent directory (umask 077), review the source and run sha256sum -c SOURCE-SHA256SUMS.txt. Keep the invitation private.
Run bash link.sh connect ${device} ${origin} there. Send me the official sign-in link privately and keep it running for approval. Resume with bash link.sh connect. If sign-in was interrupted before approval use bash link.sh connect authorize. If the monitor falsely reports offline and permitted, run HEXIGRID_ASSUME_NETWORK_UP=1 bash link.sh connect authorize. Preserve TLS, proxy and cloud controls. Continue on permitted relays. Request required approvals. Do not treat unspecified as prohibited. Try normal startup within existing permissions.
Review the verified bundle before using it. Reuse this directory for every future command.`;
  const pair = `Run bash link.sh storage-check --framework dot. Only after Running, complete Python health and durable protected storage pass, pair once. Supply the final invitation including its fragment through private stdin to bash link.sh pair --framework dot --name "$DOT_DISPLAY_NAME". Set DOT_DISPLAY_NAME to your name first, or the device name if unnamed. Keep credentials out of logs and arguments.
Require saved:true. Save connectionId and grants. Reopen the same device and HOME. Run bash link.sh status --connection ID and bash link.sh heartbeat --connection ID using that ID. Confirm both signed responses. For future actions use bash link.sh --help and bundle/SKILL.md within the saved grants. Resume with bash link.sh dot-inbox --connection ID. Never pair again for a network retry. Report the exact failed step without secrets.`;
  return {
    ...(reconnect ? {} : { device }),
    setupTitle: reconnect ? 'Reconnect this Dot' : 'Pair this Dot',
    ownerInstructions: reconnect ? 'Paste once in the same private Dot chat.' :
      `Paste everything once in your Dot’s private chat, even if it appears as a text file. Approve device ${device} when asked. Keep the invitation private.`,
    agentPrompt: [first, pair, ...(!reconnect ? ['SOURCE ZIP ' + archive.toString('base64')] : []), invitationUrl].join('\n\n')
  };
}
