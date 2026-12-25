import { createMcpClient, validateMcpServer, validateMcpValue, normalizeMcpTaskHistory,
  publicMcpTaskRecord, publicMcpTaskSnapshot, updateMcpTaskHistory } from './vendor/mcp-protocol.mjs';
import { evaluatePolicy, RISK_LEVELS } from './policy.mjs';

const allowed = new Set(['read_local', 'network_read', 'write_workspace', 'run_tools', 'external_write', 'generate_media']);
function webServer(input) {
  if (input?.transport !== 'http') throw new Error('Choose a secure web server. Programs run on their container host.');
  const server = validateMcpServer(input);
  const url = new URL(server.url);
  if (url.search) throw new Error('Use the server address without a query string. Put a token in the protected field.');
  if (!server.local && (url.hostname.startsWith('[') || /^[0-9.]+$/.test(url.hostname) ||
      !url.hostname.includes('.') || /\.(local|internal|localhost)\.?$/i.test(url.hostname)))
    throw new Error('Use a public HTTPS server name or a local server on this device.');
  return server;
}

async function post(server, headers, body, signal, id) {
  const { url } = webServer(server);
  signal.throwIfAborted();
  const native = window.Capacitor?.Plugins?.HexiMcpHttp ||
    (window.Capacitor?.isPluginAvailable?.('HexiMcpHttp') ? window.Capacitor.registerPlugin('HexiMcpHttp') : null);
  if (native) {
    const requestId = crypto.randomUUID();
    const stop = () => { void native.cancel({ requestId }).catch(() => {}); };
    signal.addEventListener('abort', stop, { once:true });
    try {
      const response = await native.post({ requestId, url, headers, body, id });
      signal.throwIfAborted();
      return {
        statusCode:response.status, headers:response.headers, resume() {}, destroy() {},
        async *[Symbol.asyncIterator]() { yield new TextEncoder().encode(response.body); }
      };
    } finally { signal.removeEventListener('abort', stop); }
  }
  let response;
  try {
    response = await fetch(url, { method:'POST', body, headers, signal, mode:'cors', redirect:'error',
      credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store' });
  } catch {
    throw new Error(signal.aborted ? 'The MCP request stopped.' : 'Cannot reach this server. Check its address and that it allows this browser to connect.');
  }
  const reader = response.body?.getReader();
  const close = () => { void reader?.cancel().catch(() => {}); };
  return {
    statusCode:response.status, headers:Object.fromEntries(response.headers), resume:close, destroy:close,
    async *[Symbol.asyncIterator]() {
      if (!reader) return;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return;
          yield value;
        }
      } finally { close(); }
    }
  };
}
const client = createMcpClient({ post });
const visible = ({ credentialRef, url, ...server }) => server;
export function publicMcp(state) {
  return { mcpServers:(state.mcpServers || []).map(visible),
    mcpTasks:normalizeMcpTaskHistory(state.mcpTaskHistory).map(publicMcpTaskRecord) };
}

export function createDeviceMcp({ keys, failure, id, now, read, receipt, activity, write }) {
  const temporary = new Map(), running = new Map();
  function close() {
    for (const controller of running.values()) controller.abort();
    running.clear();
    temporary.clear();
  }
  const get = ref => keys ? keys.get(ref) : temporary.get(ref);
  const erase = async ref => { if (ref) { if (keys) await keys.remove(ref); else temporary.delete(ref); } };
  async function request(pathname, method, body) {
    const route = /^\/api\/mcp(?:\/(mcp-[a-z0-9-]+)(?:\/(test|enable|call|secrets|tasks)(?:\/(mcp-task-[a-z0-9-]+)(?:\/(cancel|respond))?)?)?)?$/.exec(pathname);
    if (!route) failure(404, 'Unknown MCP server action.');
    const [, serverId, action, taskId, operation] = route;
    const snapshot = read();
    const server = snapshot.mcpServers?.find(s => s.id === serverId);
    if (serverId && !server) failure(404, 'MCP server not found.');
    if (!serverId && method === 'GET') return { servers:publicMcp(snapshot).mcpServers };
    const mode = !serverId ? 'add' : method === 'DELETE' && !action ? 'remove' : action;
    const expected = { add:'POST', test:'POST', enable:'PATCH', call:'POST', secrets:'PUT', remove:'DELETE', tasks:operation ? 'POST' : 'GET' };
    if (expected[mode] !== method || (mode !== 'tasks' && taskId)) failure(405, 'Unsupported MCP action.');
    const history = normalizeMcpTaskHistory(snapshot.mcpTaskHistory);
    const task = history.find(t => t.id === taskId && t.serverId === serverId);
    if (mode === 'tasks' && !taskId) return { tasks:history.filter(t => t.serverId === serverId).map(publicMcpTaskRecord) };
    const calling = mode === 'call' || mode === 'tasks';
    const tool = calling && server.tools.find(t => t.name === (mode === 'call' ? body.tool : task?.toolName));
    const grant = tool && server.toolGrants?.[tool.name];
    if (calling && (!server.enabled || !tool || !grant?.approved || grant.digest !== tool.digest ||
        !allowed.has(grant.capability) || !RISK_LEVELS.includes(grant.risk) ||
        (mode === 'tasks' && (!task || task.serverIdentity !== server.serverIdentity ||
          task.toolSetDigest !== server.toolSetDigest || task.toolDigest !== tool.digest))))
      failure(409, 'Check this server and enable its reviewed tools first.');
    const disabling = mode === 'enable' && body.enabled === false;
    const revoking = disabling || mode === 'remove' || mode === 'secrets';
    const capability = mode === 'tasks' && !operation ? 'network_read' : operation === 'respond' ? 'external_write' : grant?.capability || 'run_tools';
    const risk = mode === 'test' ? 'medium' : mode === 'tasks' && !operation || disabling ? 'low' :
      operation === 'respond' ? 'medium' : grant?.risk || 'high';
    function verify(state = read()) {
      const current = state.mcpServers?.find(s => s.id === serverId);
      if (state.localRestoreVersion !== snapshot.localRestoreVersion || (server && current?.revision !== server.revision))
        failure(409, 'This connection changed. Check the current tools and try again.');
      const policy = evaluatePolicy({ approvalPolicy:state.settings.approvalPolicy, ownerAction:true, capability, risk });
      if (policy.decision === 'deny') failure(403, policy.reason);
      if (!disabling && policy.decision === 'ask' && body.approved !== true && !(mode === 'tasks' && !operation))
        failure(409, policy.reason, { approvalRequired:true, policy });
      return current;
    }
    verify(snapshot);
    const target = serverId || id('mcp');
    if (revoking) running.get(target)?.abort();
    else if (running.has(target)) failure(409, 'This server is busy. Wait for the current request to finish.');
    const controller = new AbortController();
    running.set(target, controller);
    const { signal } = controller;
    const commit = async (change, detail, status = 'completed') => {
      let result;
      await write(current => {
        const saved = verify(current);
        signal.throwIfAborted();
        current.mcpServers ||= [];
        result = change(current, saved);
        if (saved && (!calling || status === 'failed')) saved.revision = crypto.randomUUID();
        receipt(current, { action:target + ':' + (operation || mode), risk, capability, status, detail });
        activity(current, 'mcp', detail);
      });
      return result;
    };
    let created, bearer;
    try {
      if (mode === 'remove') {
        await commit(current => {
          current.mcpServers = current.mcpServers.filter(s => s.id !== target);
          current.mcpTaskHistory = (current.mcpTaskHistory || []).filter(t => t.serverId !== target);
        }, 'Removed ' + server.name + ' from this device.');
        await erase(server.credentialRef);
        return { removed:true };
      }
      if (mode === 'add' || mode === 'secrets') {
        const input = webServer(server || body);
        const token = body.secrets?.bearer || '';
        if (typeof token !== 'string' || token.length > 8000 || /[\s\x00-\x1f]/.test(token)) failure(400, 'Enter a valid bearer token.');
        if (token) {
          created = 'mcp-' + crypto.randomUUID();
          if (keys) await keys.put(created, token); else temporary.set(created, token);
        }
        const saved = await commit((current, existing) => {
          if (!existing && current.mcpServers.some(s => s.url === input.url)) failure(409, 'This server is already saved. Use Credentials to update it.');
          const next = { ...input, id:target, credentialRef:created, hasSecrets:Boolean(created), tools:[],
            toolGrants:{}, enabled:false, revision:crypto.randomUUID() };
          if (existing) current.mcpServers[current.mcpServers.indexOf(existing)] = next;
          else current.mcpServers.push(next);
          return next;
        }, input.name + ' is saved and disabled until reviewed.');
        created = undefined;
        await erase(server?.credentialRef);
        return { server:visible(saved) };
      }
      if (mode === 'enable') {
        if (!disabling && (body.enabled !== true || !server.tools.length || !server.serverIdentity ||
            !server.toolSetDigest || server.toolSetDigest !== body.expectedToolSetDigest)) failure(409, 'Discover and review the current tools first.');
        const grants = Object.create(null);
        if (!disabling) for (const t of server.tools) {
          const rule = body.toolGrants?.[t.name];
          if (rule?.approved !== true || !allowed.has(rule.capability) || !['low','medium','high','critical'].includes(rule.risk))
            failure(409, 'Review the capability and risk of every tool.');
          grants[t.name] = { capability:rule.capability, risk:rule.risk, approved:true, digest:t.digest };
        }
        const saved = await commit((_, s) => {
          s.toolGrants = grants; s.enabled = !disabling;
          return s;
        }, (disabling ? 'Disabled ' : 'Enabled reviewed tools on ') + server.name + '.');
        return { server:visible(saved) };
      }
      bearer = server.credentialRef && await get(server.credentialRef);
      if (server.hasSecrets && !bearer) failure(409, 'Use Credentials to re-enter the token on this device.');
      const secrets = { bearer };
      verify();
      if (mode === 'test') {
        const result = await client.discoverMcpServer({ ...server, serverIdentity:'' }, secrets, { signal });
        const saved = await commit((_, s) => {
          const changed = s.toolSetDigest !== result.toolSetDigest || s.serverIdentity !== result.serverIdentity;
          if (changed) Object.assign(s, { enabled:false, toolGrants:{} });
          Object.assign(s, result, { lastCheckedAt:now(), lastError:'' });
          return s;
        }, server.name + ' reported ' + result.tools.length + ' tools.');
        return { server:visible(saved) };
      }
      const options = { signal, expectedToolSetDigest:server.toolSetDigest, expectedToolDigest:tool.digest,
        beforeCall() { signal.throwIfAborted(); verify(); } };
      if (mode === 'call') {
        validateMcpValue(tool.inputSchema, body.input || {});
        let recordId;
        options.onTaskCreated = async ({ reference }) => {
          recordId = 'mcp-task-' + crypto.randomUUID();
          await commit(current => {
            current.mcpTaskHistory = updateMcpTaskHistory(current.mcpTaskHistory, {
              id:recordId, serverId, serverIdentity:server.serverIdentity, toolName:tool.name, toolDigest:tool.digest,
              toolSetDigest:server.toolSetDigest, reference, createdAt:now(), status:'working'
            });
          }, server.name + ' accepted ' + tool.name + '.');
        };
        const result = await client.callMcpTool(server, secrets, tool.name, body.input || {}, options);
        if (recordId) return { result:{ task:{ recordId } } };
        await commit(() => {}, server.name + ' · ' + tool.name, result.isError ? 'failed' : 'completed');
        return { result };
      }
      const readTask = () => client.readMcpTask(server, secrets, tool.name, task.reference, options);
      let remote;
      if (operation === 'cancel') {
        await client.cancelMcpTask(server, secrets, tool.name, task.reference, options);
      } else {
        remote = await readTask();
        if (operation === 'respond') {
          const responses = Object.entries(body.responses || {});
          if (!responses.length || responses.length > 10) failure(400, 'Answer the pending task requests.');
          const inputs = Object.create(null);
          for (const [key, text] of responses) {
            if (remote.task.raw?.inputRequests?.[key]?.method !== 'sampling/createMessage' || typeof text !== 'string' ||
                !text.trim() || text.length > 20000) failure(400, 'Answer only the outstanding text requests.');
            inputs[key] = { role:'assistant', model:'HexiGrid owner', stopReason:'endTurn', content:[{ type:'text', text }] };
          }
          await client.updateMcpTask(server, secrets, tool.name, task.reference, inputs, options);
          remote = await readTask();
        }
      }
      const updated = { ...task, status:remote?.task.status || 'cancel_requested', updatedAt:now() };
      await commit(current => {
        current.mcpTaskHistory = updateMcpTaskHistory(current.mcpTaskHistory, updated);
      }, server.name + ' · ' + tool.name + ' · ' + updated.status);
      return publicMcpTaskSnapshot(updated, remote);
    } catch (error) {
      if (created) await erase(created);
      if (!signal.aborted && ['MCP_IDENTITY_CHANGED','MCP_TOOL_DRIFT'].includes(error.code)) {
        await commit((_, s) => Object.assign(s, { enabled:false, toolGrants:{}, lastError:error.message }),
          server.name + ' changed. Review its tools again.', 'failed');
      }
      if (signal.aborted) failure(409, 'MCP request cancelled.');
      if (error.status) throw error;
      failure(400, bearer ? error.message.split(bearer).join('[redacted]') : error.message);
    } finally { if (running.get(target) === controller) running.delete(target); }
  }
  return { request, close };
}
