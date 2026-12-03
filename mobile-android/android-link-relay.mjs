import { PublicAgentRelay } from '../lib/public-agent-relay.mjs';

/** Reuse the existing relay transport with the phone's Link authority. */
export class AndroidLinkRelay extends PublicAgentRelay {
  constructor({ host, ...options }) {
    if (!host || typeof host.processRelayMessage !== 'function') throw new TypeError('Phone Link authority is required.');
    super({ ...options, state: host.state });
    this.host = host;
  }

  async processRequest(peerId, payload) {
    if (this.peers.get(peerId)?.channel !== 'companion') return;
    const result = await this.host.processRelayMessage({ peerId, channel: 'companion', payload });
    if (result.kind === 'reply') this.sendToPeer(peerId, result.message.payload);
  }
}
