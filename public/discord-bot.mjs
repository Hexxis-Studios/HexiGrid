import { DestinationError } from './destination-http.mjs';

const id = value => typeof value === 'string' && /^\d{15,22}$/.test(value);

export async function discordAccount(api) {
  const { data } = await api('/users/@me');
  if (data.bot !== true || !id(data.id)) throw new DestinationError('Connect a Discord bot created in your Developer Portal.');
  return { botId:data.id, name:data.username };
}

export async function discordServers(api) {
  let after = '0';
  const servers = [];
  for (;;) {
    const { data } = await api('/users/@me/guilds?limit=200&after=' + after);
    if (!Array.isArray(data)) throw new DestinationError('Discord did not return your bot’s servers.');
    for (const guild of data) if (id(guild.id)) servers.push({ id:guild.id, name:guild.name });
    if (data.length < 200 || !id(data.at(-1).id) || after === data.at(-1).id) break;
    after = data.at(-1).id;
  }
  return servers;
}

export async function discordChannels(api, server) {
  if (!id(server)) throw new DestinationError('Choose a server for this bot.');
  const { data } = await api('/guilds/' + server + '/channels');
  return data.filter(channel => [0, 5].includes(channel.type) && channel.guild_id === server && id(channel.id))
    .map(channel => ({ id:channel.id, name:channel.name, server }));
}

export function discordQuestion(message, bot) {
  if (!bot.enabled || !id(bot.botId) || !id(message?.id) || !id(message?.author?.id) || !id(message.channel_id) ||
    message.webhook_id || message.author.bot || message.author.system || message.author.id === bot.botId ||
    ![0,19].includes(message.type) || typeof message.content !== 'string') return;
  const mention = new RegExp('<@!?' + bot.botId + '>', 'g');
  const dm = !message.guild_id;
  if (dm ? !bot.dms :
      !bot.channels?.some(channel => channel.server === message.guild_id && channel.id === message.channel_id) ||
      !message.mentions?.some(user => user.id === bot.botId) || !mention.test(message.content)) return;
  const content = message.content.replace(mention, '').trim();
  if (!content) return;
  return { id:message.id, channel:message.channel_id, dm, author:message.author.id, content };
}

export function discordReply(content, question) {
  // Trim at a Unicode boundary. No model output can ping a user, role, or everyone.
  const reply = String(content || '').trim();
  if (!reply) throw new DestinationError('The selected model did not return an answer.');
  const text = reply.length > 2000 ? reply.slice(0,1999).replace(/[\uD800-\uDBFF]$/, '') + '…' : reply;
  return {
    content:text, allowed_mentions:{ parse:[], replied_user:false }, nonce:question.id, enforce_nonce:true,
    ...(question.dm ? {} : { message_reference:{ message_id:question.id, fail_if_not_exists:true } })
  };
}

const defaultGateway = 'wss://gateway.discord.gg/';
function gatewayUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'wss:' && /^(?:[a-z0-9-]+\.)*discord\.gg$/.test(url.hostname) &&
        /^gateway(?:-[a-z0-9-]+)?\.discord\.gg$/.test(url.hostname) && !url.port && !url.username && !url.password) return url.origin + '/';
  } catch {}
  return defaultGateway;
}

// One resumable gateway per enabled bot on this device. No message-content privileged intent.
export function connectDiscord({ socket, token, bot, verify, receive, status }) {
  let ws, seq = null, session = '', gateway = defaultGateway, awaiting = false, stopped = false;
  let pulse, retry, watchdog, failures = 0, lastIdentify = 0;
  const reset = () => { seq = null; session = ''; gateway = defaultGateway; };
  const detach = () => {
    clearTimeout(pulse);
    clearTimeout(retry);
    clearTimeout(watchdog);
    const previous = ws;
    ws = null;
    try { previous?.close(1000); } catch {}
  };
  function close() { stopped = true; detach(); }
  function valid() {
    if (stopped) return false;
    try { verify(); return true; }
    catch { close(); return false; }
  }
  function reconnect(code) {
    detach();
    if ([4004,4010,4011,4012,4013,4014].includes(code)) {
      status('offline', code === 4004 ? 'Discord rejected this bot token. Reconnect the bot.' : 'Discord declined the bot session (' + code + '). Check the bot configuration.');
      close();
    } else if (valid()) {
      if ([4007,4009].includes(code)) reset();
      status('reconnecting');
      const delay = Math.min(45000, 1200 * 2 ** Math.min(6,failures++)) + Math.random()*1000;
      retry = setTimeout(open, Math.max(delay, session ? 0 : lastIdentify + 5500 - Date.now()));
    }
  }
  function open() {
    if (!valid()) return;
    awaiting = false;
    let current;
    try { current = ws = new socket(gateway + '?v=10&encoding=json'); }
    catch { return reconnect(); }
    function send(op, d) {
      if (ws !== current || !valid()) return;
      try { current.send(JSON.stringify({ op,d })); }
      catch { reconnect(); }
    }
    watchdog = setTimeout(() => { if (ws === current) reconnect(); }, 30000);
    current.onclose = event => { if (ws === current) reconnect(event.code); };
    current.onerror = () => { if (ws === current) reconnect(); };
    current.onmessage = event => {
      if (ws !== current || !valid()) return;
      let packet;
      try { packet = JSON.parse(String(event.data)); } catch { return; }
      const { op, d, s, t } = packet || {};
      if (Number.isSafeInteger(s)) seq = s;
      if (op === 10) {
        const interval = d?.heartbeat_interval;
        if (!Number.isFinite(interval) || interval < 1000 || interval > 300000) return reconnect();
        function beat() {
          if (ws !== current) return;
          if (awaiting) return reconnect();
          awaiting = true;
          send(1, seq);
          if (ws === current) pulse = setTimeout(beat, interval);
        }
        clearTimeout(pulse);
        pulse = setTimeout(beat, Math.random()*interval);
        if (session && seq != null) send(6, { token, session_id:session, seq });
        else {
          lastIdentify = Date.now();
          send(2, { token, intents:1 | 512 | 4096, properties:{ os:globalThis.navigator?.platform || globalThis.process?.platform || 'web', browser:'HexiGrid', device:'HexiGrid' } });
        }
      } else if (op === 1) send(1,seq);
      else if (op === 11) awaiting = false;
      else if (op === 7) reconnect();
      else if (op === 9) { if (!d) reset(); reconnect(); }
      else if (op === 0 && (t === 'READY' || t === 'RESUMED')) {
        if (t === 'READY') {
          if (d?.user?.id !== bot.botId || d.user.bot !== true) return reconnect(4004);
          session = d.session_id;
          gateway = gatewayUrl(d.resume_gateway_url);
        }
        clearTimeout(watchdog);
        failures = 0;
        status('online');
      } else if (op === 0 && t === 'MESSAGE_CREATE' && session) {
        const question = discordQuestion(d, bot);
        if (question) receive(question);
      }
    };
  }
  open();
  return { close };
}
