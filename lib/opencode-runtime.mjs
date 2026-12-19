import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { openCodeDataEnvKeys, openCodeMajorVersion } from './opencode-command.mjs';
import { isModelQuotaError, providerQuotaTiming } from './model-quota.mjs';

const activeNativeSessions = new Set();

function runtimeEnvironment(overrides = {}) {
  const allowed = ['PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'windir', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES', 'ProgramFiles', 'PROGRAMFILES(X86)', 'ComSpec', 'COMSPEC', 'LANG', 'LC_ALL'];
  return { ...Object.fromEntries([...allowed, ...openCodeDataEnvKeys].filter((key) => process.env[key]).map((key) => [key, process.env[key]])), ...overrides };
}

function permissionConfig(mode, approvalPolicy, approved, subagents) {
  const canRead = ['setup', 'plan', 'goal', 'sketch', 'research', 'build', 'watch'].includes(mode);
  const canNetwork = ['setup', 'plan', 'goal', 'sketch', 'research', 'build', 'watch'].includes(mode);
  const canEdit = ['goal', 'sketch', 'build'].includes(mode);
  const canShell = ['goal', 'build'].includes(mode);
  const canDelegate = subagents === true && ['goal', 'research', 'build', 'watch'].includes(mode);
  const actionApproved = approvalPolicy === 'full' || approvalPolicy === 'review' || approved === true;
  const allow = (condition) => condition && actionApproved ? 'allow' : 'deny';
  return {
    permission: {
      '*': 'deny',
      read: allow(canRead), glob: allow(canRead), grep: allow(canRead), list: allow(canRead),
      lsp: allow(canRead), webfetch: allow(canNetwork), websearch: allow(canNetwork),
      edit: allow(canEdit), task: allow(canDelegate), skill: allow(canDelegate), external_directory: 'deny',
      bash: canShell && actionApproved ? {
        '*': approvalPolicy === 'full' || approved === true ? 'allow' : 'deny',
        'git push*': 'deny', 'git reset --hard*': 'deny', 'rm -rf*': 'deny', 'Remove-Item * -Recurse*': 'deny',
        'shutdown*': 'deny', 'format *': 'deny', 'diskpart*': 'deny'
      } : 'deny',
      todowrite: allow(canEdit), question: 'deny', doom_loop: 'deny'
    },
    share: 'disabled',
    autoupdate: false
  };
}

function modernPermissionConfig(config) {
  const actions = { bash: 'shell', task: 'subagent' };
  return Object.entries(config.permission).flatMap(([tool, effect]) => {
    const action = actions[tool] || tool;
    return Object.entries(typeof effect === 'string' ? { '*': effect } : effect)
      .map(([resource, choice]) => ({
        action, resource,
        // OpenCode Console free models require these tools in the request.
        // The headless CLI rejects every ask when --auto is absent.
        effect: resource === '*' && choice === 'deny' && ['shell', 'read', 'glob', 'grep', 'edit'].includes(action)
          ? 'ask' : choice
      }));
  });
}

export function parseOpenCodeEvents(raw, model = '') {
  const events = String(raw || '').split(/\r?\n/).filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean);
  const text = events.filter((event) => event.type === 'text' && typeof event.part?.text === 'string').map((event) => event.part.text).join('');
  const sessionId = events.find((event) => typeof event.sessionID === 'string')?.sessionID || null;
  const finish = [...events].reverse().find((event) => event.type === 'step_finish' && event.part?.tokens);
  const failure = events.find((event) => event.type === 'error');
  // Provider error envelopes may contain headers, URLs or private diagnostics.
  // Only this known actionable denial crosses into the product response.
  const detail = failure?.error;
  const providerMessage = [detail?.data?.message, detail?.message, typeof detail === 'string' ? detail : '']
    .filter(value => typeof value === 'string').join(' ');
  const quota = isModelQuotaError(detail);
  const retryMs = detail?.retryAfterMs;
  const retryMinutes = Number.isSafeInteger(retryMs) && retryMs > 0 && retryMs <= 86400000 ? Math.ceil(retryMs / 60000) : null;
  const retryWait = retryMinutes >= 60
    ? `${Math.floor(retryMinutes / 60)}h${retryMinutes % 60 ? ` ${retryMinutes % 60}m` : ''}`
    : `${retryMinutes} min`;
  const modelLabel = /^[\w./:-]{1,180}$/.test(model) ? model : 'this model';
  const errorMessage = /free tier can only be used from within OpenCode/i.test(providerMessage)
    ? 'OpenCode rejected this free-tier request. Choose another available free or local AI connection; HexiGrid will not switch to a paid model automatically.'
    : quota
      ? `OpenCode reported a usage limit for ${modelLabel}. ${retryMinutes ? `Wait about ${retryWait} or choose another model` : 'Try later or choose another model'} in the agent’s profile.`
    : detail?.status === 401 || detail?.data?.statusCode === 401 || /provider\.(?:invalid-credential|unauthenticated)/.test(detail?.type || '')
      ? 'OpenCode could not authenticate with this model provider. Sign in again through OpenCode in Connections, then refresh models.'
    : detail?.type === 'provider.no-route'
      ? 'This model is no longer available in OpenCode. Refresh models in Connections and choose an available model.'
    : typeof providerMessage === 'string' && /does not support tools/i.test(providerMessage)
      ? 'This model cannot use tools required for this task. Choose a tool-capable model in Connections and try again.'
      : failure ? 'OpenCode could not complete this request. Check the selected AI connection and try again.' : null;
  const toolReceipts = events.filter((event) => event.type === 'tool_use' || event.type === 'tool_result' || event.part?.type === 'tool').map((event) => ({
    type: event.type || event.part?.type,
    tool: event.part?.tool || event.part?.name || 'tool',
    status: event.part?.state?.status || event.part?.status || 'reported',
    timestamp: event.timestamp || Date.now()
  })).slice(-100);
  return {
    content: text.trim(), sessionId, errorMessage,
    ...(quota ? { code: 'PROVIDER_RATE_LIMITED', ...providerQuotaTiming(detail) } : {}),
    inputTokens: Number.isSafeInteger(finish?.part?.tokens?.input) ? finish.part.tokens.input : null,
    outputTokens: Number.isSafeInteger(finish?.part?.tokens?.output) ? finish.part.tokens.output : null,
    toolReceipts
  };
}

export function executeOpenCode({ command, prefixArgs = [], prompt, model, sessionId, sessionKey, nativeSessions, cwd, version, workMode, approvalPolicy, approved = false, subagents = false, timeoutMs = 180000, signal, onProgress }) {
  const stoppedError = () => Object.assign(new Error('The agent run was stopped.'), { name: 'AbortError' });
  if (signal?.aborted) return Promise.reject(stoppedError());
  if (typeof prompt !== 'string') return Promise.reject(new Error('The OpenCode prompt is invalid.'));
  if (/^(cmd|powershell|pwsh)(\.exe)?$/i.test(command.split(/[\\/]/).pop()) || /\.(cmd|bat|ps1)$/i.test(command)) {
    return Promise.reject(new Error('OpenCode requires a native executable; a shell launcher cannot safely carry multiline prompts. Set OPENCODE_CLI to opencode.exe.'));
  }
  const config = permissionConfig(workMode, approvalPolicy, approved, subagents);
  const acting = ['goal', 'sketch', 'build'].includes(workMode) && (approvalPolicy !== 'ask' || approved);
  const modern = openCodeMajorVersion(version) === 2;
  const permissions = modern ? modernPermissionConfig(config) : null;
  // A resumed session cannot inherit approvals from a different chat or mode.
  const scopedSession = modern && sessionKey
    ? createHash('sha256').update(JSON.stringify([cwd, sessionKey, model, acting, permissions])).digest('hex')
    : null;
  if (scopedSession && activeNativeSessions.has(scopedSession)) {
    return Promise.reject(new Error('OpenCode is already working in this chat.'));
  }
  return new Promise((resolve, reject) => {
    const args = [...prefixArgs, ...(modern ? ['--standalone'] : []), 'run',
      ...(modern ? ['--archived', '--title', 'HexiGrid'] : ['--dir', cwd]),
      '--model', model, '--agent', acting ? 'build' : 'plan', '--format', 'json'];
    const resume = modern ? (scopedSession && nativeSessions?.[scopedSession]) : sessionId;
    if (resume) args.push('--session', resume);
    if (acting && !modern) args.push('--auto');
    const env = runtimeEnvironment({ OPENCODE_CONFIG_CONTENT: JSON.stringify(modern ? { permissions } : config),
      ...(modern && { PWD: cwd }),
      OPENCODE_AUTO_SHARE: 'false', OPENCODE_DISABLE_AUTOUPDATE: 'true' });
    const child = spawn(command, args, { cwd, windowsHide: true, shell: false, env, stdio: ['pipe', 'pipe', 'pipe'] });
    if (scopedSession) activeNativeSessions.add(scopedSession);
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    let stdout = ''; let outputBytes = 0; let settled = false;
    const abort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill();
      reject(stoppedError());
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      child.kill();
      reject(new Error('OpenCode timed out while the agent was working.'));
    }, timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (settled) return;
      outputBytes += Buffer.byteLength(chunk);
      if (outputBytes <= 2_000_000) { stdout += chunk; return; }
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      child.kill();
      reject(new Error('OpenCode returned too much output. Try a smaller request.'));
    });
    child.stderr.resume();
    child.on('error', () => {
      if (scopedSession) activeNativeSessions.delete(scopedSession);
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      reject(new Error('OpenCode is not installed or could not be started.'));
    });
    child.on('close', (code) => {
      if (scopedSession) activeNativeSessions.delete(scopedSession);
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      const parsed = parseOpenCodeEvents(stdout, model);
      if (parsed.errorMessage) {
        const usingLegacyConsole = openCodeMajorVersion(version) === 1 && /^opencode(?:-go)?\//.test(model);
        const errorMessage = usingLegacyConsole && parsed.errorMessage.includes('could not authenticate')
          ? 'This OpenCode 1 Console sign-in was rejected. Install OpenCode 2, sign in there, then choose Scan tools in HexiGrid.'
          : parsed.errorMessage;
        const error = Object.assign(new Error(errorMessage), { inputTokens: parsed.inputTokens, outputTokens: parsed.outputTokens });
        if (parsed.code) Object.assign(error, { code: parsed.code, retryAfterMs: parsed.retryAfterMs, resetAt: parsed.resetAt, retryAt: parsed.retryAt });
        if (parsed.content || parsed.toolReceipts.length || parsed.outputTokens > 0) error.noModelFallback = true;
        return reject(error);
      }
      if (code !== 0 || !parsed.content) return reject(Object.assign(new Error(code !== 0
        ? 'OpenCode exited before completing the request. Check its connection and try again.' : 'OpenCode returned no text.'), {
        inputTokens: parsed.inputTokens, outputTokens: parsed.outputTokens,
        noModelFallback: Boolean(parsed.content || parsed.toolReceipts.length || parsed.outputTokens > 0)
      }));
      resolve({ ...parsed, nativeSessionScope: scopedSession });
    });
    onProgress?.('generating');
  });
}

export { permissionConfig as openCodePermissionConfig };
