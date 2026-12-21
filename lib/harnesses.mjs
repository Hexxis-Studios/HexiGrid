import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { openCodeDataEnvKeys, openCodeMajorVersion, resolveOpenCodeCommand } from './opencode-command.mjs';
import { modelPoolAddress } from './model-pool.mjs';
import { isModelQuotaError, providerQuotaTiming } from './model-quota.mjs';

const DEFINITIONS = Object.freeze([
  { id: 'opencode', label: 'OpenCode', env: 'OPENCODE_CLI', command: 'opencode', authArgs: ['auth', 'list'], versionArgs: ['--version'] },
  { id: 'claude-code', label: 'Claude Code', env: 'CLAUDE_CLI', command: 'claude', authArgs: ['auth', 'status', '--json'], versionArgs: ['--version'] },
  { id: 'grok', label: 'Grok', env: 'GROK_CLI', command: 'grok', versionArgs: ['--version'] },
  { id: 'codex', label: 'Codex', env: 'CODEX_CLI', command: 'codex', authArgs: ['login', 'status'], versionArgs: ['--version'] }
]);

const SAFE_ENV_KEYS = ['PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'windir', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'ProgramFiles', 'PROGRAMFILES(X86)', 'ComSpec', 'COMSPEC', 'LANG', 'LC_ALL'];
const CODEX_REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

function commandExists(command) {
  const value = String(command || '');
  if (!value) return false;
  if (path.isAbsolute(value) || /[\\/]/.test(value)) return existsSync(value);
  const pathValue = process.env.PATH || process.env.Path || '';
  const extensions = process.platform === 'win32' ? ['', ...(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';')] : [''];
  return pathValue.split(path.delimiter).filter(Boolean).some((folder) => extensions.some((extension) => existsSync(path.join(folder, value + extension))));
}

function resolveCommand(definition) {
  const configured = process.env[definition.env];
  const npmShim = process.env.APPDATA ? path.join(process.env.APPDATA, 'npm', `${definition.command}.cmd`) : '';
  const grokNative = definition.id === 'grok' && process.env.USERPROFILE ? path.join(process.env.USERPROFILE, '.grok', 'bin', 'grok.exe') : '';
  const command = configured || (grokNative && existsSync(grokNative) ? grokNative : npmShim && existsSync(npmShim) ? npmShim : definition.command);
  if (definition.id === 'grok' && /\.(cmd|bat|ps1)$/i.test(command)) return { command, prefixArgs: [], installed: false };
  if (definition.id === 'opencode') {
    try {
      const native = resolveOpenCodeCommand();
      return { command: native.command, prefixArgs: native.args, installed: commandExists(native.command) };
    } catch { return { command, prefixArgs: [], installed: false }; }
  }
  if (process.platform === 'win32' && /\.ps1$/i.test(command)) {
    return { command: commandExists('pwsh.exe') ? 'pwsh.exe' : 'powershell.exe', prefixArgs: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', command], installed: existsSync(command) };
  }
  if (process.platform === 'win32' && /\.cmd$/i.test(command)) return { command: 'cmd.exe', prefixArgs: ['/d', '/s', '/c', command], installed: existsSync(command) };
  return { command, prefixArgs: [], installed: commandExists(command) };
}

async function grokStatus(resolved) {
  return new Promise((resolve) => {
    const env = Object.fromEntries(SAFE_ENV_KEYS.filter(key => process.env[key]).map(key => [key, process.env[key]]));
    const child = spawn(resolved.command, [...resolved.prefixArgs, '--no-auto-update', 'agent', 'stdio'], { windowsHide: true, env, stdio: ['pipe', 'pipe', 'ignore'] });
    let buffer = '';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      child.kill();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), 8000);
    child.on('error', () => finish(null));
    child.on('close', () => finish(null));
    child.stdin.on('error', () => finish(null));
    child.stdout.on('data', chunk => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop();
      for (const line of lines) {
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message.id === 1) finish(message.error ? null : message.result?._meta || null);
      }
    });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'hexigrid',version:'1.0.0'}}})}\n`);
  });
}

export function grokModelsFromStatus(status) {
  if (!status?.defaultAuthMethodId) return [];
  const models = Array.isArray(status.modelState?.availableModels) ? status.modelState.availableModels : [];
  const parsed = models.map(item => {
    const id = String(item?.modelId || '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(id)) return null;
    const meta = item?._meta || {};
    const choices = meta.supportsReasoningEffort === true && Array.isArray(meta.reasoningEfforts) ? meta.reasoningEfforts : [];
    const supportedReasoningEfforts = choices.map(choice => {
      const value = String(choice?.id || choice?.value || '').trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(value)) return null;
      return { reasoningEffort: value, label: String(choice?.label || value).trim().slice(0, 100), description: String(choice?.description || '').trim().slice(0, 180) };
    }).filter(Boolean);
    const current = choices.find(choice => choice?.id === meta.reasoningEffort || choice?.value === meta.reasoningEffort) || choices.find(choice => choice?.default === true);
    const defaultReasoningEffort = String(current?.id || current?.value || '').trim();
    return { id, label: String(item.name || '').trim().slice(0, 120) || id,
      isCurrent: id === status.modelState?.currentModelId,
      defaultReasoningEffort: supportedReasoningEfforts.some(choice => choice.reasoningEffort === defaultReasoningEffort) ? defaultReasoningEffort : '',
      supportedReasoningEfforts: [...new Map(supportedReasoningEfforts.map(choice => [choice.reasoningEffort, choice])).values()] };
  }).filter(Boolean);
  return [...new Map(parsed.map(model => [model.id, model])).values()];
}

export async function discoverGrokModels() {
  return grokModelsFromStatus(await grokStatus(harnessCommand('grok')));
}

function harnessAuthError(id) {
  const message = id === 'claude-code'
    ? 'Claude Code rejected the saved sign-in. Open Connections → Claude → Computer tool, sign in again, then resend your message.'
    : id === 'codex' ? 'Codex could not sign in. Sign in to Codex CLI, then scan tools again.'
    : id === 'grok' ? 'Grok rejected the saved sign-in. Open Connections → Grok → Computer tool and sign in again.'
    : 'The tool could not authenticate. Sign in again in AI connections.';
  return Object.assign(new Error(message), { code: 'HARNESS_AUTH_REQUIRED' });
}

function rejectedLogin(text) {
  return /not signed in|not logged in|no auth credentials|(?:oauth (?:access )?token|credential|authentication|authorization) (?:is |has )?(?:failed|invalid|expired)|failed to authenticate|invalid (?:oauth |access )?(?:token|credentials?|api key)|authentication_error/i.test(text);
}

export function runHarnessProcess(command, args, { cwd = process.cwd(), timeoutMs = 15000, signal, extraEnvKeys = [], envOverrides = {}, onStdout, onStderr, finishOnExit = false, input, maxStdoutChars = 2_000_000, rejectOversizedStdout = false, modelHarness } = {}) {
  return new Promise((resolve, reject) => {
    if (input !== undefined && typeof input !== 'string') return reject(new Error('The local harness input is invalid.'));
    const allowedEnvKeys = new Set([...SAFE_ENV_KEYS, ...(Array.isArray(extraEnvKeys) ? extraEnvKeys : [])]);
    const env = Object.fromEntries([...allowedEnvKeys].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
    for (const [key, value] of Object.entries(envOverrides || {})) {
      if (!allowedEnvKeys.has(key) || typeof value !== 'string' || !value || value.length > 16000 || value.includes('\0')) {
        reject(new Error('The local harness environment is invalid.'));
        return;
      }
      env[key] = value;
    }
    // Close stdin after the optional prompt so non-interactive tools do not
    // wait for more input. This also keeps long prompts out of process argv.
    const child = spawn(command, args, { cwd, windowsHide: true, env, signal, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    if (input !== undefined) {
      child.stdin.on('error', () => {}); // The child may exit before consuming input.
      child.stdin.end(input, 'utf8');
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn, value) => { if (settled) return; settled = true; clearTimeout(timer); fn(value); };
    const timer = setTimeout(() => { child.kill(); finish(reject, new Error('The local harness did not respond in time.')); }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      if (rejectOversizedStdout && stdout.length + text.length > maxStdoutChars) {
        child.kill();
        finish(reject, new Error('The local harness returned too much output.'));
        return;
      }
      if (stdout.length < maxStdoutChars) stdout += text.slice(0, maxStdoutChars - stdout.length);
      if (!settled) onStdout?.(text);
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      if (stderr.length < 20_000) stderr += text.slice(0, 20_000 - stderr.length);
      if (!settled) onStderr?.(text);
    });
    child.on('error', () => finish(reject, new Error('The local harness could not be started.')));
    const complete = (code) => {
      if (code === 0) return finish(resolve, { stdout, stderr });
      const authenticationFailed = rejectedLogin(`${stdout}\n${stderr}`);
      if (modelHarness && !authenticationFailed && !signal?.aborted && code > 0) {
        // A CLI can emit a structured model error and then exit nonzero.
        let failedTurn;
        try {
          if (modelHarness === 'codex') parseCodexOutput(stdout);
          if (modelHarness === 'claude-code') parseClaudeOutput(stdout);
        } catch (error) {
          if (error.code === 'PROVIDER_RATE_LIMITED' || error.code === 'HARNESS_AUTH_REQUIRED') return finish(reject, error);
          failedTurn = error;
        }
        if (isModelQuotaError(stderr)) {
          const error = harnessLimitError(stderr, Boolean(stdout.trim()) || modelHarness === 'claude-code');
          if (failedTurn?.inputTokens != null) error.inputTokens = failedTurn.inputTokens;
          if (failedTurn?.outputTokens != null) error.outputTokens = failedTurn.outputTokens;
          return finish(reject, error);
        }
        if (failedTurn?.noModelFallback || failedTurn?.inputTokens != null || failedTurn?.outputTokens != null) return finish(reject, failedTurn);
      }
      finish(reject, authenticationFailed ? harnessAuthError(modelHarness)
        : new Error('The local harness reported that it is not ready.'));
    };
    child.on('close', complete);
    if (finishOnExit) child.on('exit', (code) => {
      complete(code);
      // A browser opened by a CLI can inherit these pipes and keep them open
      // after the sign-in process has already exited.
      child.stdout.destroy();
      child.stderr.destroy();
    });
  });
}

function codexChatGPTLogin(result) {
  return /logged in (?:using|with) chatgpt\b/i.test(result.stdout + '\n' + result.stderr);
}

// Only the CLI's own Claude account status establishes plan access. A
// successful API, proxy or token login alone can use separate billing.
export function claudePlanLogin(stdout) {
  try {
    const value = JSON.parse(stdout);
    return value?.loggedIn === true && value.authMethod === 'claude.ai' &&
      value.apiProvider === 'firstParty' && !value.apiKeySource &&
      ['pro', 'max', 'ultra', 'team', 'enterprise'].includes(value.subscriptionType);
  } catch { return false; }
}

function authenticated(id, output) {
  const plain = String(output || '').replace(/\x1b\[[0-9;]*m/g, '').trim();
  if (!plain || /not logged|not authenticated|no credentials|0 credentials/i.test(plain)) return false;
  if (id === 'claude-code') {
    try { const value = JSON.parse(plain); return value.loggedIn === true || value.authenticated === true || value.status === 'authenticated'; } catch { return /logged in|authenticated/i.test(plain); }
  }
  if (id === 'codex') return /logged in|authenticated/i.test(plain);
  const useful = plain.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !/^credentials:?$/i.test(line) && !/^[-=]+$/.test(line));
  return useful.length > 0;
}

export async function detectHarnesses() {
  return Promise.all(DEFINITIONS.map(async (definition) => {
    const resolved = resolveCommand(definition);
    if (!resolved.installed) return { id: definition.id, label: definition.label, installed: false, authenticated: false, version: '' };
    const extraEnvKeys = definition.id === 'codex' ? ['CODEX_HOME'] :
      definition.id === 'opencode' ? openCodeDataEnvKeys : [];
    let version = '';
    let isAuthenticated = false;
    let consoleAuthenticated = false;
    let chatGPTLogin = false;
    let claudePlan = false;
    try {
      if (definition.id === 'opencode') version = await readOpenCodeVersion(resolved);
      else {
        const result = await runHarnessProcess(resolved.command, [...resolved.prefixArgs, ...definition.versionArgs], { timeoutMs: 8000, extraEnvKeys });
        version = result.stdout.trim().split(/\r?\n/)[0].slice(0, 100);
      }
    } catch { /* installed commands may not expose a version */ }
    try {
      if (definition.id === 'grok') isAuthenticated = Boolean((await grokStatus(resolved))?.defaultAuthMethodId);
      else {
        const modernOpenCode = definition.id === 'opencode' && openCodeMajorVersion(version) === 2;
        const args = modernOpenCode ? ['--standalone', ...definition.authArgs, '--format', 'json'] : definition.authArgs;
        const result = await runHarnessProcess(resolved.command, [...resolved.prefixArgs, ...args], { timeoutMs: 12000, extraEnvKeys });
        if (definition.id === 'codex') chatGPTLogin = codexChatGPTLogin(result);
        if (definition.id === 'claude-code') claudePlan = claudePlanLogin(result.stdout);
        if (modernOpenCode) {
          const credentials = JSON.parse(result.stdout || '[]');
          isAuthenticated = Array.isArray(credentials) && credentials.some(item => item?.connections?.length);
          consoleAuthenticated = Array.isArray(credentials) && credentials.some(item => item?.id === 'opencode' && item.connections?.length);
        } else isAuthenticated = authenticated(definition.id, `${result.stdout}\n${result.stderr}`);
      }
    } catch { isAuthenticated = false; }
    return { id: definition.id, label: definition.label, installed: true, authenticated: isAuthenticated, version,
      ...(definition.id === 'codex' && { chatGPTLogin }),
      ...(definition.id === 'claude-code' && { claudePlan }),
      ...(definition.id === 'opencode' && { consoleAuthenticated }) };
  }));
}

export async function readOpenCodeConsoleAccounts(tool, cwd) {
  const { stdout } = await runHarnessProcess(tool.command, [...tool.prefixArgs, '--standalone', 'auth', 'list', '--format', 'json'], {
    cwd, timeoutMs: 12000, extraEnvKeys: openCodeDataEnvKeys
  });
  const entries = JSON.parse(stdout);
  if (!Array.isArray(entries)) throw new Error('OpenCode could not list its saved sign-ins.');
  return (entries.find(entry => entry.id === 'opencode')?.connections || [])
    .filter(account => account.type === 'credential' && account.method === 'oauth' && typeof account.id === 'string')
    .map(account => ({ id: account.id, label: typeof account.label === 'string' ? account.label.trim().slice(0, 200) : '' }));
}

export function newOpenCodeConsoleAccount(before, after) {
  const old = new Set(before.map(account => account.id));
  const added = after.filter(account => !old.has(account.id));
  return added.length === 1 ? added[0] : null;
}

export async function readOpenCodeVersion({ command, prefixArgs }) {
  const { stdout, stderr } = await runHarnessProcess(command, [...prefixArgs, '--version'], {
    timeoutMs: 8000, extraEnvKeys: openCodeDataEnvKeys
  });
  const version = `${stdout}\n${stderr}`.split(/\r?\n/).map(line => line.trim())
    .find(line => openCodeMajorVersion(line));
  if (!version) throw new Error('Could not identify the OpenCode runtime. Reconnect OpenCode and refresh its models.');
  return version.slice(0, 100);
}

export function harnessCommand(id) {
  const definition = DEFINITIONS.find((item) => item.id === id);
  if (!definition) throw new Error('Unknown local harness.');
  const resolved = resolveCommand(definition);
  if (!resolved.installed) throw new Error(`${definition.label} is not installed on this computer.`);
  return { ...resolved, id: definition.id, label: definition.label };
}

export function publicHarnessConnection(record) {
  return { id: record.id, connectedAt: record.connectedAt, enabled: record.enabled !== false };
}

export function defaultHarnessModel(id) {
  const definition = DEFINITIONS.find((item) => item.id === id);
  if (!definition || id === 'opencode') return null;
  // The Codex CLI can inherit a stale or unsupported model from its own
  // profile. Keep the HexiGrid route stable, but pass an explicit model to
  // the CLI so linked probes and owner jobs are deterministic. Owners can
  // override this without changing the route id via CODEX_MODEL.
  const remoteModel = id === 'codex' ? (process.env.CODEX_MODEL || 'gpt-5.6-terra') : '';
  return { id: `harness:${id}:default`, label: `${definition.label} · signed-in default`, provider: definition.label, free: false, cloud: true, harnessId: id, remoteModel };
}

// Prefer the owner's requested low-cost test model only when the active CLI
// actually advertises it; an explicit local override remains authoritative.
export function selectCodexDefaultModel(models, configured = process.env.CODEX_MODEL) {
  const available = Array.isArray(models) ? models : [];
  if (configured) return available.find(model => model.id === configured) || null;
  return available.find(model => model.id.toLowerCase() === 'gpt-6-luna') || null;
}

function normalizeCodexModels(data) {
  if (!Array.isArray(data)) return [];
  return data.map((item) => {
    const id = String(item?.id || item?.model || '').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(id)) return null;
    const supportedReasoningEfforts = (Array.isArray(item.supportedReasoningEfforts) ? item.supportedReasoningEfforts : [])
      .map((effort) => {
        const value = String(effort?.reasoningEffort || effort?.value || effort || '').trim().toLowerCase();
        if (!CODEX_REASONING_EFFORTS.has(value)) return null;
        return { reasoningEffort: value, description: String(effort?.description || '').trim().slice(0, 180) };
      }).filter(Boolean);
    return {
      id,
      label: String(item.displayName || item.name || id).trim().slice(0, 120),
      defaultReasoningEffort: CODEX_REASONING_EFFORTS.has(String(item.defaultReasoningEffort || '').toLowerCase())
        ? String(item.defaultReasoningEffort).toLowerCase() : '',
      supportedReasoningEfforts: [...new Map(supportedReasoningEfforts.map((effort) => [effort.reasoningEffort, effort])).values()]
    };
  }).filter(Boolean);
}

/** Restricted environment shared by native Codex catalog and image sessions. */
export function codexChildEnvironment() {
  return Object.fromEntries([...SAFE_ENV_KEYS,'CODEX_HOME'].filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
}

export async function discoverCodexModels({ timeoutMs = 15000 } = {}) {
  const harness = harnessCommand('codex');
  return new Promise((resolve, reject) => {
    const env = codexChildEnvironment();
    const child = spawn(harness.command, [...harness.prefixArgs, 'app-server', '--listen', 'stdio://'], {
      cwd: process.cwd(), env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    });
    let requestId = 0, initializeRequestId = 0, listRequestId = 0, buffer = '', settled = false, closed = false, result = null, failure = null;
    const catalog = new Map(), cursors = new Set();
    let timeout, terminateTimer;
    const finish = (error, value) => {
      if (settled) return;
      settled = true; failure = error || null; result = value || null;
      clearTimeout(timeout);
      try { child.stdin.end(); } catch { /* process may already be closed */ }
      terminateTimer = setTimeout(() => { if (!closed) { try { child.kill(); } catch { /* best effort */ } } }, error ? 0 : 500);
      if (closed) { clearTimeout(terminateTimer); error ? reject(error) : resolve(value); }
    };
    const send = (message) => {
      if (!settled && child.stdin.writable) child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    const sendRequest = (method, params) => {
      const id = ++requestId; send({ jsonrpc: '2.0', method, id, params }); return id;
    };
    child.stdout.setEncoding?.('utf8');
    child.stdout.on('data', (chunk) => {
      if (settled) return;
      buffer += chunk;
      // A broken CLI must not grow the host's memory indefinitely while
      // HexiGrid waits for a newline-delimited catalog response.
      if (buffer.length > 16_000_000) return finish(new Error('Codex model catalog response is too large.'));
      const lines = buffer.split(/\r?\n/); buffer = lines.pop() || '';
      for (const line of lines) {
        let message; try { message = JSON.parse(line); } catch { continue; }
        if (message.id === initializeRequestId) {
          if (message.error) return finish(new Error('Codex model catalog initialization failed.'));
          send({ method: 'initialized', params: {} });
          listRequestId = sendRequest('model/list', { includeHidden: false });
        } else if (message.id === listRequestId && listRequestId) {
          if (message.error) return finish(new Error('Codex did not provide a model catalog.'));
          for (const model of normalizeCodexModels(message.result?.data)) catalog.set(model.id, model);
          const cursor = message.result?.nextCursor;
          if (cursor) {
            if (typeof cursor !== 'string' || cursors.has(cursor)) return finish(new Error('Codex returned an invalid model catalog cursor.'));
            cursors.add(cursor);
            listRequestId = sendRequest('model/list', { includeHidden: false, cursor });
          } else if (catalog.size) finish(null, [...catalog.values()]);
          else finish(new Error('Codex returned no selectable models.'));
        }
      }
    });
    child.on('error', () => finish(new Error('Codex model catalog could not be read.')));
    child.on('close', () => {
      closed = true; clearTimeout(terminateTimer);
      if (!settled) { settled = true; clearTimeout(timeout); reject(new Error('Codex model catalog closed before responding.')); }
      else failure ? reject(failure) : resolve(result);
    });
    timeout = setTimeout(() => finish(new Error('Codex model catalog request timed out.')), Math.max(1000, Math.min(timeoutMs, 30000)));
    initializeRequestId = sendRequest('initialize', { clientInfo: { name: 'hexigrid-model-catalog', title: 'HexiGrid Codex model catalog', version: '1.0.0' } });
  });
}

// OpenCode also runs configured local/keyless models. Its credential inventory
// is not a prerequisite for connecting the CLI; individual providers still
// enforce their own authentication when called. Other CLIs require sign-in.
export function harnessCanConnect(status) {
  return status?.installed === true && (status.id === 'opencode' || status.authenticated === true);
}

export function harnessDefinitions() {
  return DEFINITIONS.map(({ id, label }) => ({ id, label }));
}

function withHarnessUsage(error, usage) {
  if (Number.isSafeInteger(usage?.input_tokens) && usage.input_tokens >= 0) error.inputTokens = usage.input_tokens;
  if (Number.isSafeInteger(usage?.output_tokens) && usage.output_tokens >= 0) error.outputTokens = usage.output_tokens;
  if (error.outputTokens > 0) error.noModelFallback = true;
  return error;
}

function harnessLimitError(failure, noModelFallback, usage = failure?.usage) {
  return withHarnessUsage(Object.assign(new Error('The local AI connection reached a usage limit. Try again later.'), {
    code: 'PROVIDER_RATE_LIMITED', ...providerQuotaTiming(failure), noModelFallback
  }), usage);
}

export function parseClaudeOutput(raw) {
  try {
    const value = JSON.parse(String(raw).trim());
    if (value.is_error) {
      const message = typeof value.result === 'string' ? value.result : '';
      if (rejectedLogin(message) || value.error === 'authentication_failed' || value.error?.type === 'authentication_error') {
        throw withHarnessUsage(harnessAuthError('claude-code'), value.usage);
      }
      if (isModelQuotaError(message) || isModelQuotaError(value.error)) {
        throw harnessLimitError(value, ![0, 1].includes(value.num_turns) || Boolean(value.usage?.output_tokens));
      }
      throw withHarnessUsage(new Error('Claude Code reported an error. Check its account connection and try again.'), value.usage);
    }
    const content = String(value.result || value.text || value.message?.content || '').trim();
    if (!content) throw withHarnessUsage(new Error('Claude Code returned no reply.'), value.usage);
    return { content, sessionId: value.session_id || null, inputTokens: value.usage?.input_tokens ?? null, outputTokens: value.usage?.output_tokens ?? null, toolReceipts: [] };
  } catch (error) {
    if (error.code === 'PROVIDER_RATE_LIMITED' || error.message === 'Claude Code returned no reply.' || error.message === 'Claude Code reported an error. Check its account connection and try again.' || error.code === 'HARNESS_AUTH_REQUIRED') throw error;
    throw new Error('Claude Code returned an unreadable reply.');
  }
}

export function parseCodexOutput(raw) {
  const events = String(raw).split(/\r?\n/).filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  const messages = events.filter((event) => event.type === 'item.completed' && event.item?.type === 'agent_message').map((event) => event.item.text).filter(Boolean);
  const terminal = events.findLast(event => ['turn.failed', 'turn.completed', 'error'].includes(event.type));
  const failure = terminal?.error || terminal;
  if (terminal?.type !== 'turn.completed' && rejectedLogin(failure?.message || '')) {
    throw withHarnessUsage(harnessAuthError('codex'), terminal?.usage || failure?.usage);
  }
  if (terminal?.type !== 'turn.completed' && isModelQuotaError(failure)) {
    throw harnessLimitError(failure, events.some(event => event.item || event.type?.startsWith('item.')), terminal.usage || failure.usage);
  }
  const usage = [...events].reverse().find((event) => event.type === 'turn.completed')?.usage || {};
  if (!messages.length || terminal?.type === 'turn.failed') {
    const error = withHarnessUsage(new Error(terminal?.type === 'turn.failed' ? 'Codex could not finish the turn.' : 'Codex returned no reply.'),
      terminal?.usage || failure?.usage || usage);
    if (events.some(event => event.item || event.type?.startsWith('item.'))) error.noModelFallback = true;
    throw error;
  }
  const cachedInputTokens = Number.isSafeInteger(usage.cached_input_tokens) && usage.cached_input_tokens >= 0 &&
    usage.cached_input_tokens <= usage.input_tokens ? usage.cached_input_tokens : undefined;
  return { content: messages.join('\n').trim(), sessionId: null, inputTokens: usage.input_tokens ?? null, outputTokens: usage.output_tokens ?? null,
    ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }), toolReceipts: [] };
}

export function codexPoolBaseUrl(baseUrl, workspaceRef = '') {
  const origin = modelPoolAddress(baseUrl);
  if (workspaceRef && !/^[a-f0-9]{64}$/.test(workspaceRef)) throw new Error('The selected Codex workspace is unavailable.');
  return `${origin}${workspaceRef ? `/_hexigrid/workspaces/${workspaceRef}` : ''}/backend-api/codex`;
}

export async function executeTextHarness({ id, prompt, model = '', reasoningEffort = '', cwd, timeoutMs = 180000, signal, pool = null, requireChatGPT = false, requirePlan = requireChatGPT, onProgress }) {
  const harness = harnessCommand(id);
  if (pool && id !== 'codex') throw new Error('Only the Codex CLI can use the local Codex LB account pool.');
  if (id === 'claude-code') {
    if (requirePlan) {
      const login = await runHarnessProcess(harness.command, [...harness.prefixArgs, 'auth', 'status', '--json'], {
        cwd, timeoutMs: 12000, signal
      });
      if (!claudePlanLogin(login.stdout)) throw new Error('Sign in to Claude Code with a Claude subscription and scan tools again to use your plan.');
    }
    const args = [...harness.prefixArgs, '--print', '--output-format', 'json', '--permission-mode', 'plan'];
    if (model) args.push('--model', model);
    return parseClaudeOutput((await runHarnessProcess(harness.command, args, { cwd, timeoutMs, signal, input: prompt, modelHarness: id })).stdout);
  }
  if (id === 'grok') {
    const args = [...harness.prefixArgs, '--no-auto-update', '--minimal', '--no-subagents', '--no-memory', '--disable-web-search', '--tools', '', '--disallowed-tools', 'search_tool,use_tool', '--deny', 'MCPTool', '--output-format', 'plain'];
    if (model) args.push('--model', model);
    if (reasoningEffort) {
      const effort = String(reasoningEffort).trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(effort)) throw new Error('The Grok thinking level is invalid.');
      args.push('--reasoning-effort', effort);
    }
    args.push('-p', '-');
    const content = (await runHarnessProcess(harness.command, args, { cwd, timeoutMs, signal, input: prompt, modelHarness: id })).stdout.trim();
    if (!content) throw new Error('Grok returned no reply.');
    return { content, sessionId: null, inputTokens: null, outputTokens: null, toolReceipts: [] };
  }
  if (id === 'codex') {
    const args = [...harness.prefixArgs, 'exec'];
    if (requirePlan && !pool) {
      // A user may have switched the CLI to an API key since catalog discovery.
      const login = await runHarnessProcess(harness.command, [...harness.prefixArgs, 'login', 'status'], {
        cwd, timeoutMs: 12000, signal, extraEnvKeys: ['CODEX_HOME']
      });
      if (!codexChatGPTLogin(login)) throw new Error('Sign in to Codex CLI with ChatGPT to use your plan.');
      args.push('--ignore-user-config', '-c', 'model_provider="openai"');
    }
    if (pool) {
      if (typeof pool.apiKey !== 'string' || !pool.apiKey || pool.apiKey.length > 16000) throw new Error('The temporary Codex LB key is unavailable.');
      const workspaceRef = typeof pool.workspaceRef === 'string' ? pool.workspaceRef : '';
      const codexBaseUrl = codexPoolBaseUrl(pool.baseUrl, workspaceRef);
      args.push('--ignore-user-config', '--ephemeral');
      args.push('-c', 'model_provider="hexigrid_pool"');
      args.push('-c', 'model_providers.hexigrid_pool.name="Codex LB"');
      args.push('-c', `model_providers.hexigrid_pool.base_url="${codexBaseUrl}"`);
      args.push('-c', 'model_providers.hexigrid_pool.wire_api="responses"');
      args.push('-c', 'model_providers.hexigrid_pool.env_key="HEXIGRID_WORKER_KEY"');
      args.push('-c', 'model_providers.hexigrid_pool.requires_openai_auth=false');
      args.push('-c', 'model_providers.hexigrid_pool.http_headers={"x-hexigrid-pool-worker"="1"}');
      args.push('-c', 'shell_environment_policy.ignore_default_excludes=false');
      args.push('-c', 'shell_environment_policy.exclude=["HEXIGRID_WORKER_KEY"]');
    }
    args.push('--json', '--sandbox', 'read-only', '--skip-git-repo-check');
    if (model) args.push('--model', model);
    const effort = String(reasoningEffort || '').trim().toLowerCase();
    if (CODEX_REASONING_EFFORTS.has(effort)) args.push('-c', `model_reasoning_effort="${effort}"`);
    args.push('-');
    let partialLine = '';
    const onStdout = onProgress ? chunk => {
      const lines = (partialLine + chunk).split(/\r?\n/);
      partialLine = lines.pop().slice(-2_000_000);
      for (const line of lines) {
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event?.type === 'turn.started') onProgress('generating');
        if (event?.type === 'item.started' && event.item?.type === 'command_execution') onProgress('command');
        if (event?.type === 'item.completed' && event.item?.type === 'command_execution') onProgress('generating');
      }
    } : undefined;
    return parseCodexOutput((await runHarnessProcess(harness.command, args, {
      cwd, timeoutMs, signal, onStdout, input: prompt, modelHarness: id,
      extraEnvKeys: pool ? ['CODEX_HOME', 'HEXIGRID_WORKER_KEY'] : ['CODEX_HOME'],
      envOverrides: pool ? { HEXIGRID_WORKER_KEY: pool.apiKey } : {}
    })).stdout);
  }
  throw new Error('This harness requires its dedicated runtime adapter.');
}
