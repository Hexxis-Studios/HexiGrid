import { createHash, randomBytes } from 'node:crypto';
import { connect } from 'node:net';
import ssh2 from 'ssh2';
const { Client, utils } = ssh2;

// xmit-dev/srv.us backend/main.go endpointURLs, c153c354 (0BSD).
// The remote service name depends only on the public key and service number.
// Never let server output supply a forwarding target or an invitation URL.
const host = 'srv.us';
const hostKey = 'oG4TmU4TFvLkEOWN80+x+ITOMfFRyusJ1IC7ZBYAKTM';
const service = 1;
const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
export function dotRelayOriginForKey(key) {
  const bytes = createHash('sha256').update(key.getPublicSSH()).update(Buffer.from([0]))
    .update(String(service)).digest().subarray(0,16);
  let bits = 0, carry = 0, name = '';
  for (const byte of bytes) {
    carry = (carry << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      name += alphabet[(carry >>> bits) & 31];
    }
  }
  if (bits) name += alphabet[(carry << (5-bits)) & 31];
  return 'https://' + name + '.' + host;
}

async function loadKey(vault, ref, create) {
  if (!vault?.isAvailable()) throw Error('Unlock the credential vault on this PC to connect a Dot.');
  let secret = await vault.get(ref);
  if (!secret && create && vault.isAvailable()) {
    const created = utils.generateKeyPairSync('ed25519').private;
    await vault.set(ref, created);
    secret = await vault.get(ref);
    if (created.trim() !== secret?.trim()) throw Error('Could not verify the saved Dot relay key.');
  }
  const key = secret && utils.parseKey(secret);
  if (key?.type !== 'ssh-ed25519' || !key.isPrivateKey()) throw Error('The saved Dot relay key could not be opened. Check this PC’s credential vault.');
  return {key, secret};
}

export class DotStableRelay {
  #client;
  #session;
  #sockets = new Set();
  #url = '';
  #connected = false;
  #challenge;
  checkChallenge(value) { return !!this.#challenge && value === this.#challenge; }
  constructor(vault, ref) {
    this.vault = vault;
    this.ref = ref;
  }
  status() {
    return {available:true, provider:'srv.us', stable:true, running:this.#connected, url:this.#url,
      reconnecting:!!this.#session?.origin && !this.#connected};
  }
  async start(localUrl) {
    if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(localUrl)) throw Error('Expected the local Dot relay.');
    const port = Number(new URL(localUrl).port);
    if (!port || this.#session) throw Error('The Dot relay is already in use.');
    this.#session = {port, attempt:0};
    return this.resume();
  }
  // Repair only the outgoing SSH session. Keeping the same local server
  // preserves pending approval keys, paired replies and the user's address.
  resume() {
    const session = this.#session;
    if (!session) return Promise.reject(Error('The Dot relay has stopped.'));
    if (this.#connected) return Promise.resolve(this.status());
    if (session.pending) return session.pending;
    clearTimeout(session.timer);
    session.timer = undefined;
    session.pending = this.#open(session).finally(() => {
      session.pending = undefined;
      if (session !== this.#session || this.#connected) return;
      if (session.origin) this.#retry(session);
      else this.stop();
    });
    return session.pending;
  }
  #retry(session) {
    if (session !== this.#session || !session.origin || session.timer || session.pending) return;
    const delay = Math.min(30000,1000 * 2 ** Math.min(session.attempt++,5));
    session.timer = setTimeout(() => {
      if (session === this.#session) this.resume().catch(() => {});
    }, delay);
    session.timer.unref();
  }
  async #open(session) {
    const {port} = session;
    const client = this.#client = new Client();
    try {
      const {key, secret} = await loadKey(this.vault,this.ref,!session.origin);
      if (client !== this.#client) throw Error('Dot connection cancelled.');
      const origin = dotRelayOriginForKey(key);
      if (session.origin && session.origin !== origin) throw Error('The saved Dot relay key changed.');
      this.#url = origin;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => fail('The HTTPS relay did not answer. Check access to srv.us on port 22.'), 12000);
        const fail = message => {
          clearTimeout(timer);
          if (client === this.#client) {
            this.#disconnect();
            this.#retry(session);
          }
          reject(Error(message));
        };
        client.on('error', () => fail('Cannot connect to srv.us. Check internet access on this PC.'));
        client.once('close', () => fail('The HTTPS relay disconnected.'));
        client.on('tcp connection', (info, accept, deny) => {
          if (client !== this.#client || info.destIP !== 'localhost' || info.destPort !== service ||
              this.#sockets.size >= 64) return deny();
          const stream = accept();
          const local = connect({host:'127.0.0.1',port});
          this.#sockets.add(local);
          local.setTimeout(90000, () => local.destroy());
          local.on('error', () => local.destroy());
          stream.on('error', () => local.destroy());
          stream.on('close', () => local.destroy());
          local.on('close', () => { this.#sockets.delete(local); stream.destroy(); });
          stream.pipe(local).pipe(stream);
        });
        client.once('ready', () => {
          if (client !== this.#client) return;
          client.shell(false, (error, channel) => {
            if (error || client !== this.#client) return fail('Cannot open the Dot relay session.');
            channel.on('error', () => fail('The Dot relay session failed.'));
            channel.on('close', () => fail('The Dot relay session closed.'));
            channel.resume();
            client.forwardIn('localhost',service,err => {
              if (err || client !== this.#client) return fail('The HTTPS address could not be registered.');
              clearTimeout(timer);
              resolve();
            });
          });
        });
        client.connect({host, port:22, username:'nomatch', privateKey:secret, readyTimeout:8500,
          keepaliveInterval:15000,keepaliveCountMax:3, algorithms:{serverHostKey:['ssh-ed25519']},
          hostVerifier:raw => createHash('sha256').update(raw).digest('base64').replace(/=+$/,'') === hostKey});
      });
      // A port registration alone does not prove the public hostname points here.
      const challenge = this.#challenge = randomBytes(24).toString('hex');
      const response = await fetch(this.#url+'/healthz', {redirect:'error',signal:AbortSignal.timeout(6500),
        headers:{'x-hexigrid-check':challenge,'cache-control':'no-store'}});
      await response.body?.cancel();
      if (response.status !== 200 || response.headers.get('x-hexigrid-ready') !== createHash('sha256').update(challenge).digest('hex')
          || client !== this.#client) throw Error('The Dot HTTPS address did not reach this PC.');
      this.#challenge = undefined;
      this.#connected = true;
      session.origin = origin;
      session.attempt = 0;
      return this.status();
    } catch (error) {
      if (client === this.#client) this.#disconnect();
      const message = /^(The (Dot|HTTPS|saved)|Could not verify|Cannot (open|connect)|Unlock the credential)/.test(error.message)
        ? error.message : 'Could not verify your Dot address. Check access to srv.us on this PC.';
      throw Object.assign(new Error(message),{code:'DOT_RELAY_UNAVAILABLE'});
    }
  }
  stop() {
    clearTimeout(this.#session?.timer);
    this.#session = undefined;
    this.#disconnect();
  }
  #disconnect() {
    const client = this.#client;
    this.#client = undefined;
    this.#challenge = undefined;
    this.#connected = false;
    this.#url = '';
    for (const local of this.#sockets) local.destroy();
    this.#sockets.clear();
    client?.destroy();
  }
}
