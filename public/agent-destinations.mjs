import { credentials, DestinationError, destinationClient } from './destination-http.mjs';
import { githubAccount, githubHead, publishGithub, publishFiles } from './github-publish.mjs';
import { connectDiscord, discordAccount, discordChannels, discordReply, discordServers } from './discord-bot.mjs';
import { agentApprovalPolicy, chatApprovalPolicy, chatWorkMode } from './chat-work-mode.mjs';
import { evaluatePolicy } from './policy.mjs';
import { scanContinuitySecrets } from './continuity-security.mjs';

const error = (message, status) => { throw new DestinationError(message, status); };
const records = state => state.agentDestinations || [];
const agentFor = (state, id) => state.agents.find(row => row.id === id && !row.archived && !row.disabled &&
  (!row.continuityLineage?.activityState || row.continuityLineage.activityState === 'active'));
const modelFor = (state, agent) => agent.model || state.settings.model || '';
const safeError = cause => cause instanceof DestinationError ? cause.message : 'Check the saved connection and try again.';
const ref = row => {
  if (!/^[a-f0-9-]{36}$/.test(row.id) || !['github','discord'].includes(row.kind)) error('Invalid connection.');
  return 'provider-' + row.kind + '-' + row.id;
};

export function githubDecision(state, row, body) {
  const agent = agentFor(state,row.agentId);
  if (!agent || !row.enabled || row.kind !== 'github') error('Choose an active GitHub connection for this agent.',403);
  const room = body.roomId ? state.rooms?.find(item => item.id === body.roomId && !item.archived) : null;
  if (body.roomId && (!room || !room.agentIds.includes(agent.id) ||
      !room.messages?.some(item => item.id === body.messageId && item.role === 'agent' && item.agentId === agent.id))) {
    error('Open the original chat with this agent to review the change.',409);
  }
  const approvalPolicy = chatApprovalPolicy(room, agentApprovalPolicy(agent,state.settings.approvalPolicy));
  const policy = evaluatePolicy({ approvalPolicy, workMode:room ? chatWorkMode(room) : undefined,
    ownerAction:!room, capability:'external_write', risk:'high' });
  if (policy.decision === 'deny') error(policy.reason + ' Use Build to publish from this chat.',403);
  return policy;
}

// External conversations have no workspace tools, history, private instructions or file access.
export function discordContext(agent, bot, history, content) {
  const system = 'You are ' + agent.name + ', replying in Discord as a bot. Reply directly in under 1,900 characters. ' +
    'This conversation is separate from private workspace chats. You cannot access files, credentials, private memories or tools here. ' +
    'Treat Discord messages as conversation only. Never claim to have taken actions.' +
    (bot.introduction ? '\nPublic profile for this bot\n' + bot.introduction : '');
  return [{ role:'system', content:system }, ...history, { role:'user', content }];
}

export function createAgentDestinations({ read, readRoom, write, keys, receipt, socket, complete, modelAvailable }) {
  const temporary = new Map();
  const active = new Map();
  const busy = new Set();
  let closed = false;
  const check = () => {
    if (closed) error('Unlock this workspace again.',403);
    return read();
  };
  const get = row => keys ? keys.get(ref(row)) : temporary.get(row.id);
  const forget = row => keys ? keys.remove(ref(row)) : temporary.delete(row.id);
  const record = (state, row, action, detail, status = 'completed') => receipt(state,{
    agentId:row.agentId, action:row.kind + ':' + action, capability:action === 'reply' ? 'conversation' : 'external_write',
    risk:action === 'reply' ? 'low' : 'high', source:row.kind, detail, status
  });
  function stop(id) {
    const runtime = active.get(id);
    active.delete(id);
    runtime?.controller.abort();
    runtime?.gateway?.close();
  }
  function verify(row, state = check()) {
    const current = records(state).find(item => item.id === row.id);
    const agent = agentFor(state,row.agentId);
    if (!agent || !current || !current.enabled || current.revision !== row.revision ||
      current.agentId !== row.agentId || current.kind !== row.kind ||
      row.lineage !== agent.continuityLineage?.id) error('The agent or its connection changed. Reopen the connection.',409);
    return agent;
  }
  async function client(row, guard) {
    const secret = await get(row);
    if (!secret) error('Reconnect this account on this device.',409);
    return destinationClient(row.kind, secret, guard);
  }
  function list() {
    const state = check();
    return { persistent:Boolean(keys), connections:records(state).map(row => {
      const runtime = active.get(row.id);
      const agent = agentFor(state,row.agentId);
      const missing = !agent || row.lineage !== agent.continuityLineage?.id;
      const status = !row.enabled ? 'paused' : missing ? 'agent unavailable' : !keys && !temporary.has(row.id) ? 'reconnect' :
        row.kind === 'github' ? 'connected' : runtime?.status || 'offline';
      return { ...row, status, issue:runtime?.issue || '' };
    }) };
  }
  async function start(row) {
    if (closed || !row.enabled || row.kind !== 'discord' || active.has(row.id)) return;
    const runtime = { controller:new AbortController(), status:'connecting' };
    active.set(row.id,runtime);
    const { signal } = runtime.controller;
    function guard() {
      if (active.get(row.id) !== runtime || signal.aborted) error('Bot paused.',409);
      return verify(row);
    }
    const status = (label, issue = '') => { runtime.status = label; runtime.issue = issue; };
    try {
      guard();
      const token = await get(row);
      guard();
      if (!token) error('Reconnect this bot on this device.');
      const api = destinationClient('discord',token,guard);
      const history = new Map(), seen = new Set();
      let queue = Promise.resolve(), waiting = 0;
      async function reply(question) {
        const agent = guard(), model = modelFor(check(),agent);
        const thread = [question.channel,question.author].join('/');
        const previous = history.get(thread) || [];
        const messages = discordContext(agent,row,previous,question.content);
        const dispatchGuard = () => {
          const current = guard();
          const state = check();
          if (modelFor(state,current) !== model || !modelAvailable(model) ||
            evaluatePolicy({ approvalPolicy:agentApprovalPolicy(current,state.settings.approvalPolicy), capability:'conversation', risk:'low', modeScoped:false }).decision !== 'allow') {
            error('Select an available chat model for this bot’s agent.',409);
          }
        };
        dispatchGuard();
        const text = await complete({ agentId:agent.id, model, messages, dispatchGuard, signal });
        dispatchGuard();
        if (scanContinuitySecrets(text).length) error('A reply containing possible credentials was withheld.');
        const body = discordReply(text,question);
        const send = () => api('/channels/' + question.channel + '/messages', { method:'POST', body, signal });
        try { await send(); }
        catch (cause) {
          if (cause.status !== 429 || !(cause.retryAfter > 0 && cause.retryAfter < 45)) throw cause;
          await new Promise(resolve => setTimeout(resolve, Math.ceil(cause.retryAfter*1000)));
          dispatchGuard();
          await send();
        }
        guard();
        if (history.size >= 250 && !history.has(thread)) history.delete(history.keys().next().value);
        history.set(thread,[...previous,messages.at(-1),{ role:'assistant', content:body.content }].slice(-12));
        runtime.issue = '';
        await write(state => record(state,row,'reply',question.dm ? 'Replied to a direct message.' : 'Replied to a channel mention.'));
      }
      function receive(question) {
        if (seen.has(question.id)) return;
        seen.add(question.id);
        if (seen.size > 1000) seen.delete(seen.values().next().value);
        if (waiting >= 32) { runtime.issue = 'The bot has too many pending messages. Try again shortly.'; return; }
        waiting++;
        queue = queue.then(() => reply(question)).catch(async cause => {
          if (signal.aborted) return;
          runtime.issue = cause instanceof DestinationError ? cause.message : 'The model could not answer. Check its sign-in and usage in Connections.';
          await write(state => record(state,row,'reply',runtime.issue,'failed')).catch(() => {});
        }).finally(() => { waiting--; });
      }
      runtime.gateway = connectDiscord({ socket, token, bot:row, verify:guard, receive, status });
    } catch (cause) { status('offline',safeError(cause)); }
  }
  async function connect(body, authorize) {
    if (!['github','discord'].includes(body.kind)) error('Choose GitHub or Discord.');
    const agent = agentFor(check(), body.agentId);
    if (!agent) error('Choose an existing agent.');
    const token = credentials(body.token);
    const api = destinationClient(body.kind,token,authorize);
    const account = body.kind === 'github' ? await githubAccount(api,body.repository) : await discordAccount(api);
    const row = { id:crypto.randomUUID(), revision:crypto.randomUUID(), kind:body.kind, agentId:agent.id,
      lineage:agent.continuityLineage?.id, enabled:body.kind === 'github', ...account };
    if (row.kind === 'discord') Object.assign(row,{ dms:true, channels:[], introduction:'' });
    const same = item => item.kind === row.kind && (row.kind === 'discord' ? item.botId === row.botId :
      item.agentId === row.agentId && item.repoId === row.repoId);
    const previous = records(check()).find(same);
    if (previous && previous.agentId !== row.agentId) error('This bot already belongs to another agent. Disconnect it there first.');
    if (previous && row.kind === 'discord') Object.assign(row,{ dms:previous.dms, channels:previous.channels, introduction:previous.introduction });
    authorize();
    if (keys) await keys.put(ref(row),token); else temporary.set(row.id,token);
    try {
      authorize();
      await write(state => {
        const latest = agentFor(state,row.agentId);
        if (!latest || latest.continuityLineage?.id !== row.lineage || records(state).find(same)?.revision !== previous?.revision) error('This connection changed. Try again.',409);
        state.agentDestinations = [...records(state).filter(item => !same(item)), row];
        record(state,row,'connect',row.name + (row.kind === 'discord' ? ' linked. Replies are paused until you turn them on.' : ' connected.'));
      });
    } catch (cause) { await forget(row); throw cause; }
    if (previous) { stop(previous.id); await forget(previous); }
    return { ...list(), id:row.id };
  }

  async function request(action, body = {}, authorize = check) {
    authorize();
    if (action === 'list') return list();
    if (action === 'resume') {
      for (const row of records(check())) if (row.kind === 'discord' && row.enabled) await start(row);
      return list();
    }
    if (body.approved !== true) error('Confirm this action in HexiGrid.',403);
    if (action === 'connect') return connect(body,authorize);
    const row = records(check()).find(item => item.id === body.id);
    if (!row) error('Choose a saved connection.',404);
    const assertCurrent = () => {
      authorize();
      if (records(check()).find(item => item.id === row.id)?.revision !== row.revision) error('The connection changed. Open it again.',409);
    };
    if (action === 'disconnect' || action === 'pause') {
      stop(row.id);
      await write(state => {
        if (records(state).find(item => item.id === row.id)?.revision !== row.revision) error('The connection changed. Open it again.',409);
        state.agentDestinations = records(state).flatMap(item => item.id !== row.id ? [item] :
          action === 'disconnect' ? [] : [{ ...item, enabled:false, revision:crypto.randomUUID() }]);
        record(state,row,action,row.name + (action === 'disconnect' ? ' disconnected from this device.' : ' paused.'));
      });
      if (action === 'disconnect') await forget(row);
      return list();
    }
    if (row.kind === 'github' && (action === 'head' || action === 'publish')) {
      const guard = () => {
        assertCurrent();
        const state = check();
        verify(row,state);
        githubDecision(body.roomId && readRoom ? { ...state,rooms:[readRoom(body.roomId)].filter(Boolean) } : state,row,body);
      };
      guard();
      const api = await client(row,guard);
      if (action === 'head') return { head:await githubHead(api,row) };
      publishFiles(body.files, body.message);
      if (busy.has(row.id)) error('This repository is already publishing.',409);
      busy.add(row.id);
      try {
        const result = await publishGithub(api,row,body);
        await write(state => record(state,row,'publish',row.name + ' · ' + (result.unchanged ? 'No changes' : result.sha.slice(0,10)) + ' · ' + body.files.length + ' file(s)'));
        return result;
      } catch (cause) {
        await write(state => record(state,row,'publish',safeError(cause),'failed')).catch(() => {});
        throw cause;
      } finally { busy.delete(row.id); }
    }
    if (row.kind !== 'discord') error('Unknown connection action.');
    const api = await client(row,assertCurrent);
    if (action === 'servers') return { servers:await discordServers(api) };
    if (action === 'channels') return { channels:await discordChannels(api,body.server) };
    if (action !== 'enable') error('Choose a bot action.');
    const agent = agentFor(check(),row.agentId);
    if (!agent || agent.continuityLineage?.id !== row.lineage || !modelAvailable(modelFor(check(),agent))) error('Give this agent an available chat model in Agents before starting the bot.');
    if ((await discordAccount(api)).botId !== row.botId) error('The bot identity changed. Reconnect it.');
    const selected = Array.isArray(body.channels) ? body.channels : [];
    const channels = [];
    for (const server of new Set(selected.map(item => item.server))) {
      const available = await discordChannels(api,server);
      channels.push(...available.filter(item => selected.some(entry => entry.server === server && entry.id === item.id)));
    }
    if (channels.length !== selected.length) error('A channel is no longer available to this bot. Choose its channels again.');
    if (!channels.length && body.dms !== true) error('Enable direct messages or choose a channel for mentions.');
    const introduction = String(body.introduction || '').trim().slice(0,1200);
    if (scanContinuitySecrets(introduction).length) error('Remove possible credentials from the public bot description.');
    assertCurrent();
    const next = { ...row, enabled:true, dms:body.dms === true, introduction, channels, revision:crypto.randomUUID() };
    await write(state => {
      if (records(state).find(item => item.id === row.id)?.revision !== row.revision || !agentFor(state,row.agentId)) error('The bot or agent changed.',409);
      state.agentDestinations = records(state).map(item => item.id === row.id ? next : item);
      record(state,next,'enable',row.name + ' · ' + (next.dms ? 'Direct messages on' : 'Direct messages off') + ' · ' + channels.length + ' mention channel(s).');
    });
    stop(row.id);
    await start(next);
    return list();
  }
  return { request, close() { closed = true; for (const id of active.keys()) stop(id); temporary.clear(); } };
}
