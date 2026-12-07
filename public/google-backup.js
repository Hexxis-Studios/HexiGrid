let googleAccount = null;
let agentProfileSyncInFlight = false;
let agentProfileSyncTimer;
let profileSyncAttempt;
let nextAgentProfileSync = 0;
let lastAgentProfileSync;
let agentProfileSyncNeedsReview = false;
let workspaceSyncInFlight = false;
let workspaceRecoveryIssue = '';
let lastRenderedWorkspaceRevision;
let workspaceProfileRecord;
const workspaceRecordsCache = new Map();
let workspaceRecordsConflict = false;

function setGoogleAccount(account) {
  if (googleAccount?.uid !== account?.uid) {
    lastAgentProfileSync = undefined;
    agentProfileSyncNeedsReview = false;
    nextAgentProfileSync = 0;
    lastRenderedWorkspaceRevision = undefined;
    workspaceProfileRecord = undefined;
    workspaceRecordsCache.clear();
    workspaceRecordsConflict = false;
    workspaceRecoveryIssue = '';
    clearTimeout(agentProfileSyncTimer);
    agentProfileSyncTimer = undefined;
  }
  googleAccount = account || null;
  renderGoogleSummary();
  window.dispatchEvent(new CustomEvent('hexigrid:google-account', { detail: { account: googleAccount } }));
}

function googleReady() {
  const google = window.HexiGridGoogle;
  return Boolean(google && (!google.native || google.available()));
}

function workspaceSyncActionLabel() {
  const sync = state.data?.settings?.sync;
  if (sync?.canRestoreGoogleWorkspace) return 'Open saved workspace';
  if (agentProfileSyncNeedsReview || workspaceRecordsConflict) return 'Review workspace sync';
  return sync?.workspaceAgentProfilesEnabled ? 'Sync workspace now' : 'Enable workspace sync';
}

function renderSync() {
  const root = document.querySelector('#syncTools');
  if (!root || !state.data) return;
  const temporary = window.HexiGridStandalone?.isTemporarySession?.();
  const lock = document.querySelector('[data-auth-action="lock"]');
  if (lock) lock.hidden = Boolean(temporary);
  const connected = Boolean(googleAccount);
  const workspaceSyncEnabled = state.data.settings?.sync?.workspaceAgentProfilesEnabled;
  root.innerHTML = `<div class="eyebrow">OPTIONAL CLOUD BACKUP</div>
    <h3>Google Drive</h3>
    ${workspaceSyncEnabled ? '' : '<p class="panel-copy">Enable workspace sync once to open your agents, chats, memories, and settings anywhere you sign in.</p>'}
    <div class="security-status">
      <span class="status-badge ${connected ? '' : 'warn'}">${connected ? 'IDENTITY CONNECTED' : 'NOT CONNECTED'}</span>
      <span>${connected ? escapeHtml(googleAccount.email || googleAccount.displayName || 'Google account connected') : window.HexiGridGoogle?.native && !googleReady() ? 'Google sign-in is unavailable in this Android build.' : 'No Google setup or client ID is required from you.'}</span>
    </div>
    ${connected ? `<label class="editor-label">Backup history password<input id="googleBackupPassphrase" type="password" autocomplete="off" placeholder="Password for a saved backup"></label>` : ''}
    <div class="provider-actions">
      ${googleReady() && !temporary ? `<button class="${connected ? 'secondary-button' : 'primary-button'}" data-google-action="connect">${connected ? 'Choose another Google account' : 'Continue with Google'}</button>` : ''}
      ${state.data.settings?.sync?.canOpenGoogleWorkspace && !isStandaloneBrowser() ? '<button class="primary-button" data-google-action="open-workspace">Open Google workspace</button>' : ''}
      ${connected ? `<button class="primary-button" data-google-action="workspace-sync">${workspaceSyncActionLabel()}</button><details><summary>Manual backups</summary><button class="secondary-button" data-google-action="push">Back up now</button><button class="secondary-button" data-google-action="history">Backup history</button></details><button class="ghost-button" data-google-action="disconnect">Disconnect</button>` : ''}
      ${connected && (state.data.settings?.sync?.agentProfilesEnabled || workspaceSyncEnabled) ? `<button class="ghost-button" data-google-action="stop-agent-sync">${workspaceSyncEnabled ? 'Turn off workspace sync' : 'Turn off agent sync'}</button>` : ''}
    </div>
    <p id="syncFeedback" role="status">${escapeHtml(workspaceRecoveryIssue)}</p>`;
}

function renderGoogleSummary() {
  const syncAction = document.querySelector('#syncTools [data-google-action="workspace-sync"]');
  if (syncAction) syncAction.textContent = workspaceSyncActionLabel();
  const badge = document.querySelector('#googleSummaryBadge');
  const copy = document.querySelector('#googleSummaryCopy');
  const button = document.querySelector('#googleSummaryButton');
  if (!badge || !copy || !button) return;
  const connected = Boolean(googleAccount);
  const syncing = Boolean(state.data?.settings?.sync?.agentProfilesEnabled || state.data?.settings?.sync?.workspaceAgentProfilesEnabled);
  badge.textContent = connected ? 'IDENTITY CONNECTED' : 'OPTIONAL';
  badge.classList.toggle('warn', !connected);
  copy.textContent = connected
    ? syncing ? 'Encrypted agent sync is enabled on this device.' : 'Google is connected. Enable encrypted sync to use your agents on another device.'
    : 'Sign in with Google to use your agents across devices, or use HexiGrid locally.';
  if (connected && (state.data?.settings?.auth?.googleLinked || state.data?.settings?.sync?.googleWorkspaceRestoreAvailable)) {
    delete button.dataset.action;
    button.dataset.googleAction = 'workspace-sync';
    const needsRestore = state.data?.settings?.sync?.canRestoreGoogleWorkspace && window.HexiGridGoogle?.native;
    button.textContent = workspaceSyncActionLabel();
    copy.textContent = needsRestore && workspaceRecoveryIssue
      ? workspaceRecoveryIssue : 'Use your Google account to open this workspace on another device.';
  } else if (connected && !syncing) {
    delete button.dataset.action;
    button.dataset.googleAction = 'sync-agents';
    button.textContent = 'Sync agents across devices';
  } else if (!connected && googleReady()) {
    delete button.dataset.action;
    button.dataset.googleAction = 'connect';
    button.textContent = 'Continue with Google';
  } else {
    delete button.dataset.googleAction;
    button.dataset.action = 'configure-google';
    button.textContent = connected ? 'Manage Google connection' : 'Set up Google';
  }
}

async function connectGoogle({ unlock = false, force = false, openWorkspace = false } = {}) {
  if (!googleReady()) throw new Error(window.HexiGridGoogle?.native
    ? 'Google sign-in is unavailable in this Android build.'
    : 'Google sign-in did not load. Check the internet connection and reload HexiGrid.');
  const account = await window.HexiGridGoogle.connect({ force, openWorkspace });
  if (!account) return null;
  if (!isStandaloneBrowser()) {
    try {
      const idToken = await window.HexiGridGoogle.idToken();
      if (!idToken) throw new Error('Google did not finish sign-in. Choose your account again.');
      await api('/api/auth/google/firebase', { method: 'POST', body: JSON.stringify({ idToken, linkOnly: !unlock }) });
    } catch (error) {
      setGoogleAccount(null);
      renderSync();
      throw error;
    }
  }
  setGoogleAccount(account);
  renderSync();
  return account;
}
window.connectHexiGridGoogle = connectGoogle;
window.signOutHexiGridGoogle = async () => {
  setGoogleAccount(null);
  await window.HexiGridGoogle?.disconnect();
};

async function openGoogleWorkspace(account) {
  const google = window.HexiGridGoogle;
  const options = { uid: account.uid };
  const [latest] = await google.listBackups(options);
  if (!latest) return false;

  let error = '';
  let envelope;
  for (;;) {
    const input = await window.hexigridModal({
      title: 'Open your workspace',
      message: error || 'Your latest encrypted workspace is ready. Enter its backup password to open it on this device.',
      accept: 'Open workspace',
      fields: [{ label: 'Backup password', type: 'password', minLength: 12, maxLength: 400 }],
    });
    if (!input?.[0]) return false;
    if (google.current()?.uid !== account.uid) throw new Error('The Google account changed. Sign in again to open its workspace.');
    envelope ||= await google.downloadBackup(latest.id, options);
    try {
      await api('/api/backup/import', { method: 'POST', body: JSON.stringify({ envelope, passphrase: input[0], googleWorkspace: true }) });
      return true;
    } catch (issue) {
      if (issue.body?.code !== 'GOOGLE_WORKSPACE_PASSWORD') throw issue;
      error = issue.message;
    }
  }
}
window.openHexiGridGoogleWorkspace = openGoogleWorkspace;

let workspaceRecovery;

window.resumeHexiGridGoogleWorkspace = async (account, { interactive = true, reportProgress } = {}) => {
  const google = window.HexiGridGoogle;
  if (google.current()?.uid !== account.uid) throw new Error('The Google account changed.');
  if (workspaceRecovery?.uid === account.uid) return workspaceRecovery.operation;
  const operation = (async () => {
    if (navigator.onLine === false) throw new Error('Reconnect to the internet to open your saved workspace.');
    const { googleWorkspaceKeys, cacheImportedGoogleWorkspaceRoot } = await import('/google-workspace-backup.mjs');
    const record = await googleWorkspaceKeys(google, account.uid).read();
    if (!record) return false;
    if (!record.fileId) throw new Error('Your first workspace sync is still pending. Your local data is safe.');
    reportProgress?.('Downloading your encrypted workspace…');
    const envelope = await google.downloadBackup(record.fileId, { uid: account.uid, interactive, onProgress: ({ received, total }) => {
      if (total) reportProgress?.(`Downloading your encrypted workspace… ${Math.floor(received / total * 100)}%`);
    } });
    if (google.current()?.uid !== account.uid) throw new Error('The Google account changed.');
    reportProgress?.('Opening your workspace on this device…');
    const restored = await api('/api/backup/import', { method: 'POST', reportConnectivity: false,
      body: JSON.stringify({ envelope, passphrase: record.key, googleWorkspace: true, googleWorkspaceFileId: record.fileId }) });
    if (restored.workspaceRecordBase && googleAccount?.uid === account.uid && google.current()?.uid === account.uid) {
      cacheImportedGoogleWorkspaceRoot(workspaceRecordsCache, record.fileId, restored.workspaceRecordBase);
    }
    return true;
  })();
  workspaceRecovery = { uid: account.uid, operation };
  try { return await operation; }
  finally { if (workspaceRecovery?.operation === operation) workspaceRecovery = undefined; }
};

async function enableGoogleWorkspaceSync() {
  if (workspaceSyncInFlight) return;
  const google = window.HexiGridGoogle;
  const account = googleAccount;
  if (!account?.uid) return;
  if (!state.data.settings?.auth?.googleLinked && !state.data.settings?.sync?.googleWorkspaceRestoreAvailable) {
    throw new Error('Open this account’s workspace before enabling sync.');
  }
  workspaceSyncInFlight = true;
  try {
    const { googleWorkspaceChange, googleWorkspaceKeys } = await import('/google-workspace-backup.mjs');
    const keys = googleWorkspaceKeys(google, account.uid);
    let record = await keys.read();
    if (record?.fileId) {
      if (state.data.settings.sync.canRestoreGoogleWorkspace) {
        if (await window.finishHexiGridGoogleSetup(account)) notify('Your Google workspace is open.');
      } else {
        const local = await api('/api/workspace-sync', { reportConnectivity: false });
        const change = googleWorkspaceChange({ ...local, cloudFileId: record.fileId });
        if (change === 'conflict') notify('This phone or computer and Google Drive both have changes. Both copies were kept.');
        await startGoogleAgentProfileSync(true, record);
      }
      return;
    }
    if (state.data.settings.sync.canRestoreGoogleWorkspace || state.data.settings.sync.canOpenGoogleWorkspace) {
      throw new Error('Enable sync on the device with your existing workspace.');
    }
    const approved = await window.hexigridModal({ title: 'Enable workspace sync',
      message: 'Save your encrypted workspace to Google Drive. Your Google account can recover its key when you sign in on another device.',
      accept: 'Enable sync',
    });
    if (!approved) return;
    const checkAccount = () => {
      if (googleAccount?.uid !== account.uid || google.current()?.uid !== account.uid) {
        throw new Error('The Google account changed.');
      }
    };
    checkAccount();
    const drive = await google.openAgentProfileDrive({ uid: account.uid, interactive: true });
    checkAccount();
    record ||= await keys.create();
    const theme = document.documentElement.dataset.theme;
    const { envelope, fingerprint } = await api('/api/backup/export', { method: 'POST',
      body: JSON.stringify({ passphrase: record.key, theme, googleWorkspace: true, approved: true }) });
    checkAccount();
    const fileId = await drive.uploadWorkspaceBackup(envelope);
    checkAccount();
    const published = await keys.publish(record, fileId);
    workspaceProfileRecord = { uid: account.uid, expires: Date.now() + 5 * 60_000, record: published };
    await api('/api/workspace-sync', { method: 'PUT', reportConnectivity: false,
      body: JSON.stringify({ fileId, fingerprint, expectedFileId: null }) });
    notify('Workspace sync is enabled. Sign in with Google to open it on another device.');
    clearTimeout(agentProfileSyncTimer);
    agentProfileSyncTimer = undefined;
    nextAgentProfileSync = 0;
  } finally {
    workspaceSyncInFlight = false;
    scheduleAgentProfileSync();
  }
}

async function backupToGoogle() {
  const passphrase = document.querySelector('#googleBackupPassphrase')?.value || '';
  if (passphrase.length < 12) throw new Error('Use a backup password with at least 12 characters.');
  const exported = await api('/api/backup/export', { method: 'POST', body: JSON.stringify({ passphrase }) });
  await window.HexiGridGoogle.uploadBackup(exported.envelope);
  notify('Encrypted backup saved to your Google Drive.');
}

async function chooseBackup() {
  const feedback = document.querySelector('#syncFeedback');
  if (feedback) feedback.textContent = 'Loading backup history…';
  const files = await window.HexiGridGoogle.listBackups();
  if (!files.length) {
    await window.hexigridModal({ title: 'Backup history', message: 'No HexiGrid backups are stored in this Google account yet.', accept: 'Done' });
    if (feedback) feedback.textContent = 'No backups are stored in this Google account yet.';
    return;
  }
  const choice = await window.hexigridModal({
    title: 'Restore a Google backup',
    message: 'Choose a version. HexiGrid downloads the encrypted file and decrypts it only on this device.',
    accept: 'Restore selected',
    danger: true,
    fields: [{ label: 'Backup version', options: files.map((file) => `${file.id} — ${new Date(file.modifiedTime).toLocaleString()} · ${Math.round(Number(file.size || 0) / 1024)} KB`) }],
  });
  if (!choice?.[0]) return;
  const passphrase = document.querySelector('#googleBackupPassphrase')?.value || '';
  if (!passphrase) throw new Error('Enter the backup password used when this backup was created.');
  const fileId = choice[0].split(' — ')[0];
  const envelope = await window.HexiGridGoogle.downloadBackup(fileId);
  await approvedRequest('/api/backup/import', { method: 'POST', body: JSON.stringify({ envelope, passphrase, confirmReplace: true,
    ...(isStandaloneBrowser() ? { approved: true } : {}),
  }) }, 'Restore this encrypted Google backup and pause imported automation for review?');
  notify('Encrypted Google backup restored.');
  await refresh();
}

function workspaceCanSyncProfiles(settings) {
  return Boolean((settings?.auth?.googleLinked || settings?.sync?.googleWorkspaceRestoreAvailable) &&
    !settings.sync?.canRestoreGoogleWorkspace && !settings.sync?.canOpenGoogleWorkspace);
}

function canAutoSyncAgentProfiles() {
  const settings = state.data?.settings;
  return Boolean(!agentProfileSyncNeedsReview && !workspaceSyncInFlight && googleAccount?.uid &&
    (settings?.sync?.agentProfilesEnabled || workspaceCanSyncProfiles(settings)) &&
    settings.approvalPolicy !== 'ask' && !document.hidden && navigator.onLine !== false &&
    document.querySelector('#authGate')?.classList.contains('hidden'));
}

function scheduleAgentProfileSync() {
  if (!canAutoSyncAgentProfiles()) {
    lastAgentProfileSync = undefined;
    clearTimeout(agentProfileSyncTimer);
    agentProfileSyncTimer = undefined;
    return;
  }
  if (agentProfileSyncTimer !== undefined) return;
  agentProfileSyncTimer = setTimeout(async () => {
    agentProfileSyncTimer = undefined;
    nextAgentProfileSync = Date.now() + (state.data?.settings?.sync?.workspaceAgentProfilesEnabled ? 30_000 : 5 * 60_000);
    try { await startGoogleAgentProfileSync(false); }
    catch { /* Manual sync can renew access and report actionable errors. */ }
    finally { scheduleAgentProfileSync(); }
  }, Math.max(2_000, nextAgentProfileSync - Date.now()));
}

async function reviewGoogleAgentProfiles(conflicts, source) {
  if (document.querySelector('#hexigridModal:not(.hidden)')) return null;
  const names = source === 'device' ? { local: 'This device', remote: 'Synced version' } : { local: 'First synced version', remote: 'Other synced version' };
  const labels = { name: 'Name', role: 'Role', personality: 'Personality', instructions: 'Instructions', rules: 'Rules',
    appearanceDescription: 'Appearance', color: 'Color', specialties: 'Specialties' };
  const display = value => (Array.isArray(value) ? value.join('\n') : value) || '(Blank)';
  const fields = [];
  const choices = [];
  let localRemoval = false;
  for (const { id, fields: changed, local, remote, presentOnDevice } of conflicts) {
    const name = local?.name || remote.name;
    for (const field of changed) {
      let options = { [names.local]: 'local', [names.remote]: 'remote' };
      if (field === 'deletion') {
        options = { 'Keep profile': local ? 'local' : 'remote' };
        if (!presentOnDevice) options['Keep removal'] = local ? 'remote' : 'local';
        else localRemoval = true;
      } else {
        for (const [side, profile] of [['local', local], ['remote', remote]]) {
          fields.push({ label: `${name} · ${labels[field]} · ${names[side]}`, multiline: true, rows: 3, readonly: true, value: display(profile[field]) });
        }
      }
      choices.push({ id, field, index: fields.length, options });
      fields.push({ label: field === 'deletion' ? `${name} · Profile removed on one device` : `${name} · Choose ${labels[field].toLowerCase()}`,
        options: Object.keys(options), required: true, placeholder: 'Choose a version' });
    }
  }
  const selected = await window.hexigridModal({ title: 'Review agent profile changes', accept: 'Use selected versions', fields,
    message: localRemoval ? 'Choose which changes to keep. To accept a removal on this device, cancel and remove that agent from Agents before syncing again.'
      : 'Choose which changes to keep. HexiGrid will merge the edits that agree automatically.',
  });
  if (!selected) return null;
  const decisions = new Map();
  for (const { id, field, index, options } of choices) {
    if (!Object.hasOwn(options, selected[index])) return null;
    if (!decisions.has(id)) decisions.set(id, {});
    decisions.get(id)[field] = options[selected[index]];
  }
  return decisions;
}

async function openDesktopAgentDrive({ headers, interactive, checkAccount, approved = interactive }) {
  const request = (action, values = {}) => {
    checkAccount();
    return api('/api/agent-profile-sync/drive', { method: 'POST', headers, reportConnectivity: false,
      body: JSON.stringify({ action, approved, ...values }),
    });
  };
  try { await request('open'); }
  catch (error) {
    if (!interactive || error.body?.code !== 'GOOGLE_DRIVE_CONSENT') throw error;
    const { authorizationUrl, challenge } = await request('begin');
    const url = new URL(authorizationUrl);
    if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth') throw new Error('Google returned an invalid authorization address.');
    const feedback = document.querySelector('#syncFeedback');
    if (feedback) {
      const link = document.createElement('a');
      link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.textContent = 'Open Google authorization';
      feedback.replaceChildren('Finish Google authorization in your browser. ', link);
    }
    window.open(url.href, '_blank', 'noopener,noreferrer');
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, 1500));
      const result = await request('status', { challenge });
      if (result.status === 'ready') break;
      if (result.status !== 'waiting' && result.status !== 'connecting') throw new Error(result.error || 'Google authorization expired. Open agent sync to try again.');
    }
  }
  const actions = ['listRevisions', 'readRevision', 'reserveRevision', 'publishRevision'];
  if (headers['x-hexigrid-workspace-profile-sync'] === '1') {
    actions.push('downloadWorkspaceBackup', 'uploadWorkspaceRecords', 'discardWorkspaceRecords');
  }
  return Object.fromEntries(actions.map(action => [
    action, (id, envelope) => request(action, action === 'uploadWorkspaceRecords' ? { envelope: id } : { id, envelope }).then(reply => reply.result),
  ]));
}

async function syncGoogleWorkspaceRecords({ account, google, checkAccount, drive, interactive }) {
  const { googleWorkspaceKeys, googleWorkspaceRecordCloud, synchronizeGoogleWorkspaceRecords } = await import('/google-workspace-backup.mjs');
  const keys = googleWorkspaceKeys(google, account.uid);
  const record = await keys.read();
  if (!record?.fileId) return;
  const route = '/api/workspace-sync/records';
  const media = body => {
    checkAccount();
    return api('/api/workspace-sync/media', { method: 'POST', headers: { 'x-hexigrid-agent-sync-subject': account.uid },
      body: JSON.stringify(body), reportConnectivity: false });
  };
  const local = {
    readMedia: (key, record) => media({ key, record }).then(result => result.data),
    read: async () => {
      const current = await api(route, { reportConnectivity: false });
      const theme = document.documentElement.dataset.theme;
      if (current.records['preference:theme'] === undefined && window.HexiGridPreferences?.themes.includes(theme)) {
        checkAccount();
        await api('/api/settings', { method: 'PATCH', body: JSON.stringify({ workspaceTheme: theme }), reportConnectivity: false });
        return api(route, { reportConnectivity: false });
      }
      return current;
    },
    commit: body => {
      checkAccount();
      return api(route, { method: 'PUT', body: JSON.stringify(body), reportConnectivity: false });
    },
  };
  const cloud = googleWorkspaceRecordCloud({ keys, record, drive, subject: account.uid, cache: workspaceRecordsCache, checkAccount });
  const review = interactive ? async conflicts => {
    if (conflicts.length > 40 || conflicts.some(item => !item.key.startsWith('document:') && (item.local === null || item.remote === null))) return null;
    const preview = (key, value, conflict) => {
      if (key === 'preference:workspace-goals') {
        const active = value?.activeGoal;
        return `${active ? `${active.title} (${active.status})` : 'No active goal'} · ${value?.goalHistory?.length || 0} saved in history`;
      }
      if (key.startsWith('voice:')) return value?.voiceName || value?.voiceId || 'Default voice';
      if (key.startsWith('transcript:')) return value.deleted ? 'Deleted' : `${value.title} · ${value.entries.length} lines`;
      if (key.startsWith('work-mode:')) return state.data?.policyCatalog?.workModes?.find(mode => mode.id === value.mode)?.label || value.mode;
      if (key.startsWith('scope:')) return value?.projectId || 'No Memory project';
      if (key.startsWith('codex-route:')) {
        const model = value.model.split(':').at(-1);
        const account = value.codexPoolAccountId ? `Pool account …${value.codexPoolAccountId.slice(-8)}` : 'Direct Codex';
        const workspace = value.codexPoolWorkspaceRef ? ` · Workspace …${value.codexPoolWorkspaceRef.slice(-8)}` : '';
        return `${model} · ${value.modelReasoningEffort || 'Default thinking'} · ${account}${workspace}`;
      }
      if (key.startsWith('provider-route:')) {
        const [, providerId, ...model] = value.model.split(':');
        const provider = state.data?.providers?.find(item => item.id === providerId);
        return `${provider?.name || `Account …${providerId.slice(-8)}`} · ${model.join(':')}`;
      }
      const text = String(value?.content ?? value?.name ?? value?.instructions ?? value).trim().slice(0, 160);
      if (key.startsWith('message:') && (conflict.local?.movedToRoomId || conflict.remote?.movedToRoomId)) {
        const roomId = value.movedToRoomId || key.split(':')[1];
        const roomName = state.data?.rooms?.find(room => room.id === roomId)?.name || `Chat …${roomId.slice(-8)}`;
        return `${roomName} · ${text}`;
      }
      return text;
    };
    const labels = { 'preference:display-name': 'Display name', 'preference:model-policy': 'Model availability',
      'preference:assistant-model': 'Assistant model',
      'preference:communication-guide': 'Communication guide', 'preference:theme': 'Appearance theme',
      'preference:workspace-goals': 'Workspace goals' };
    const choices = await window.hexigridModal({ title: 'Review workspace edits',
      message: 'Both devices changed these records. Choose the version to sync for each record.',
      accept: 'Sync selected versions',
      fields: conflicts.map(item => ({ label: labels[item.key] || item.local?.prompt || (item.key.startsWith('avatar:') ? 'Agent avatar' : item.key.startsWith('image:') ? 'Saved image' : '') || item.local?.path || item.remote?.path ||
        (item.key.startsWith('voice:') ? `${state.data?.agents?.find(agent => agent.id === item.key.slice(6))?.name || 'Agent'} voice` : '') ||
        (item.key.startsWith('codex-route:') ? `${state.data?.agents?.find(agent => agent.id === item.key.slice('codex-route:'.length))?.name || 'Agent'} Codex connection` : '') ||
        (item.key.startsWith('provider-route:') ? `${state.data?.agents?.find(agent => agent.id === item.key.slice('provider-route:'.length))?.name || 'Agent'} provider model` : '') ||
        (item.key.startsWith('work-mode:') ? `${state.data?.agents?.find(agent => agent.id === item.key.split(':')[2])?.name || 'Agent'} work mode · ${state.data?.rooms?.find(room => room.id === item.key.split(':')[1])?.name || 'Chat'}` : '') ||
        ({ chat: 'Chat details', message: 'Saved message', note: 'Owner note', provider: 'Provider configuration', scope: 'Chat Memory project',
          transcript: 'Saved call transcript', 'folder-review': 'Project folder request', 'folder-decision': 'Project folder decision' })[item.key.split(':')[0]],
      options: [item.local && `This device · ${preview(item.key, item.local, item)}`, item.remote && `Google Drive · ${preview(item.key, item.remote, item)}`].filter(Boolean) })),
    });
    return choices ? new Map(conflicts.map((item, index) => [item.key, choices[index]?.startsWith('This device · ') ? 'local' :
      choices[index]?.startsWith('Google Drive · ') ? 'remote' : null])) : null;
  } : undefined;
  const result = await synchronizeGoogleWorkspaceRecords({ local, cloud, review });
  checkAccount();
  workspaceRecordsConflict = result.status === 'conflict';
  return result.datedMemoryConflicts ? 'dated-memory-conflict' : result.status;
}

async function syncGoogleAgentProfiles(interactive = true, workspaceRecord) {
  if (agentProfileSyncInFlight) return;
  if (!interactive && !canAutoSyncAgentProfiles()) return;
  const account = googleAccount;
  const google = window.HexiGridGoogle;
  if (!account?.uid || google?.current()?.uid !== account.uid) throw new Error('Connect the Google account you want to use for agent sync.');
  const feedback = message => { const element = document.querySelector('#syncFeedback'); if (element) element.textContent = message; };
  const headers = { 'x-hexigrid-agent-sync-subject': account.uid };
  const route = '/api/agent-profile-sync';
  const keyRoute = `${route}/key`;
  const checkAccount = () => {
    if (!interactive && !canAutoSyncAgentProfiles()) throw new Error('Agent sync is paused.');
    if (googleAccount?.uid !== account.uid || google.current()?.uid !== account.uid) throw new Error('The Google account changed. Open agent sync again.');
  };
  const local = {
    read: () => api(route, { headers, reportConnectivity: false }),
    write: body => {
      checkAccount();
      return api(route, { method: 'PUT', headers, body: JSON.stringify(body), reportConnectivity: false });
    },
  };
  agentProfileSyncInFlight = true;
  try {
    if (!workspaceRecord && workspaceCanSyncProfiles(state.data?.settings)) {
      if (workspaceProfileRecord?.uid === account.uid && workspaceProfileRecord.expires > Date.now()) {
        workspaceRecord = workspaceProfileRecord.record;
      } else {
        const { googleWorkspaceKeys } = await import('/google-workspace-backup.mjs');
        workspaceRecord = await googleWorkspaceKeys(google, account.uid).read();
        checkAccount();
        workspaceProfileRecord = { uid: account.uid, expires: Date.now() + 5 * 60_000, record: workspaceRecord };
      }
      checkAccount();
    }
    const managed = Boolean(workspaceRecord?.fileId);
    if (!managed && !interactive && !state.data?.settings?.sync?.agentProfilesEnabled) return;
    if (managed) headers['x-hexigrid-workspace-profile-sync'] = '1';
    const current = await local.read();
    if (managed && current.disabled && !interactive) return;
    let passphrase = managed ? workspaceRecord.key : undefined;
    if (!managed && current.enabled) {
      const key = await api(keyRoute, { headers, cache: 'no-store', reportConnectivity: false }).catch(() => null);
      passphrase = key?.passphrase;
    }
    let remember = false;
    if (!passphrase) {
      if (!interactive) return;
      const input = await window.hexigridModal({
        title: current.enabled ? 'Sync agent profiles' : 'Enable encrypted agent sync',
        message: 'Use the same password on each device. It protects the profiles synced with this Google account, and HexiGrid saves it in protected storage on this device when available.',
        accept: current.enabled ? 'Sync' : 'Enable and sync',
        fields: [{ label: 'Agent sync password', type: 'password', required: true, minLength: 12, maxLength: 400 }],
      });
      if (!input?.[0]) return;
      [passphrase] = input;
      remember = true;
    }
    const approved = interactive || (managed && !current.enabled);
    checkAccount();
    feedback('Syncing encrypted agent profiles…');
    const drive = state.data?.settings?.sync?.desktopAgentDrive
      ? await openDesktopAgentDrive({ headers, interactive, approved, checkAccount })
      : await google.openAgentProfileDrive({ uid: account.uid, interactive, managed });
    feedback('Syncing encrypted agent profiles…');
    const cloud = Object.fromEntries(['listRevisions', 'readRevision', 'reserveRevision', 'publishRevision'].map(method => [method, (...args) => {
      checkAccount();
      return drive[method](...args);
    }]));
    const { synchronizeAgentProfiles } = await import('/agent-profile-sync.mjs');
    const result = await synchronizeAgentProfiles({ local, cloud, subject: account.uid, passphrase, managed,
      enable: approved && !current.enabled, approved,
      previous: !interactive && lastAgentProfileSync?.managed === managed ? lastAgentProfileSync : undefined,
      reviewConflicts: interactive ? reviewGoogleAgentProfiles : undefined,
    });
    checkAccount();
    lastAgentProfileSync = result.status === 'synced' ? { ...result, managed } : undefined;
    agentProfileSyncNeedsReview = result.status === 'conflict';
    const button = document.querySelector('[data-google-action="sync-agents"]');
    if (button) button.textContent = agentProfileSyncNeedsReview ? 'Review agent sync' : 'Sync agent profiles';
    if (result.status === 'disabled') { feedback('Agent sync was turned off. Your local profiles are available.'); return; }
    if (result.status === 'conflict') {
      feedback(managed ? 'Both agent profile versions are saved. Open Workspace sync to review them.'
        : 'Both versions are saved. Open Review agent sync to choose which changes to keep.');
      return;
    }
    let saved = true;
    if (remember && result.local) {
      saved = await api(keyRoute, { method: 'PUT', headers, reportConnectivity: false,
        body: JSON.stringify({ expectedVersion: result.local.version, approved: true, passphrase }),
      }).then(() => true, () => false);
    }
    if (interactive || result.local?.version !== current.version) await refresh();
    feedback(!saved ? 'Agent profiles synced. This device could not save the sync password for next time.'
      : result.status === 'local-edits-pending' ? 'Profiles synced. A local edit is still waiting to sync.' : 'Agent profiles synced.');
    let workspaceRecordsStatus;
    if (managed && (interactive || !workspaceRecordsConflict)) {
      try {
        const status = workspaceRecordsStatus = await syncGoogleWorkspaceRecords({ account, google, checkAccount, drive, interactive });
        if (status === 'synced' || status === 'dated-memory-conflict') {
          await refresh();
          if (state.activeView === 'workspace') await loadWorkspace(state.workspaceFolder);
        }
        if (status === 'conflict') feedback('Workspace sync found conflicting edits. Both versions were kept.');
        else if (status === 'dated-memory-conflict') feedback('Dated memory histories differ. Both copies were kept.');
        else if (status === 'synced' || status === 'in-sync') feedback('Workspace records and agent profiles synced.');
      } catch (error) {
        feedback(`Workspace records couldn't sync. ${error.message}`);
        if (interactive) throw error;
      }
    } else if (managed && workspaceRecordsConflict) feedback('Workspace sync found conflicting edits. Both versions were kept.');
    return { ...result, workspaceRecordsStatus };
  } catch (error) {
    if (interactive) throw error;
    feedback('Automatic agent sync is paused. Open agent sync to try again.');
  } finally { agentProfileSyncInFlight = false; renderGoogleSummary(); }
}

function startGoogleAgentProfileSync(interactive, record) {
  if (profileSyncAttempt) return profileSyncAttempt;
  profileSyncAttempt = syncGoogleAgentProfiles(interactive, record).finally(() => { profileSyncAttempt = undefined; });
  return profileSyncAttempt;
}

window.flushHexiGridTemporaryGoogleWorkspace = async () => {
  if (!window.HexiGridStandalone?.isTemporarySession?.()) return true;
  try {
    await profileSyncAttempt;
    const synced = await startGoogleAgentProfileSync(false);
    return synced?.status === 'synced' && ['synced', 'in-sync'].includes(synced.workspaceRecordsStatus);
  } catch { return false; }
};

window.finishHexiGridGoogleSetup = async (account, options) => {
  const sync = state.data?.settings?.sync;
  if (!account || account.uid !== googleAccount?.uid || !(sync?.canRestoreGoogleWorkspace || sync?.canOpenGoogleWorkspace)) return false;
  try {
    const restored = await window.resumeHexiGridGoogleWorkspace(account, options);
    if (account.uid !== googleAccount?.uid) return false;
    const feedback = document.querySelector('#syncFeedback');
    if (workspaceRecoveryIssue && feedback?.textContent === workspaceRecoveryIssue) feedback.textContent = '';
    workspaceRecoveryIssue = '';
    if (restored) await refresh();
    else renderGoogleSummary();
    return restored;
  } catch (error) {
    if (account.uid === googleAccount?.uid) {
      workspaceRecoveryIssue = error.message;
      renderGoogleSummary();
      const feedback = document.querySelector('#syncFeedback');
      if (feedback) feedback.textContent = error.message;
    }
    throw error;
  }
};

function retryGoogleWorkspaceOnReconnect() {
  const pending = window.retryPendingHexiGridGoogleWorkspace?.({ interactive: false });
  if (pending) return pending;
  const gate = document.querySelector('#authGate');
  if ((!window.HexiGridGoogle?.native && !window.hexigridGuest) ||
      !gate?.classList.contains('hidden') || workspaceRecovery || workspaceSyncInFlight) return;
  return window.finishHexiGridGoogleSetup(googleAccount, { interactive: false }).catch(() => {});
}

document.addEventListener('click', async (event) => {
  const action = event.target.closest('[data-google-action]')?.dataset.googleAction;
  if (!action) return;
  const feedback = document.querySelector('#syncFeedback');
  try {
    if (action === 'connect') {
      const account = await connectGoogle({ force: Boolean(googleAccount) });
      if (account) {
        await refresh();
        await window.finishHexiGridGoogleSetup(account);
      }
    }
    if (action === 'open-workspace') {
      const button = event.target.closest('[data-google-action]');
      if (button.disabled) return;
      button.disabled = true;
      try {
        const account = await connectGoogle({ force: true, openWorkspace: true });
        if (account && await openGoogleWorkspace(account)) await refresh();
      } finally { button.disabled = false; }
    }
    if (action === 'push') await backupToGoogle();
    if (action === 'workspace-sync') await enableGoogleWorkspaceSync();
    if (action === 'history') await chooseBackup();
    if (action === 'sync-agents') await startGoogleAgentProfileSync(true);
    if (action === 'stop-agent-sync') {
      const headers = { 'x-hexigrid-agent-sync-subject': googleAccount.uid };
      if (state.data?.settings?.sync?.workspaceAgentProfilesEnabled) headers['x-hexigrid-workspace-profile-sync'] = '1';
      await api('/api/agent-profile-sync', { method: 'DELETE', headers, reportConnectivity: false });
      agentProfileSyncNeedsReview = false;
      await refresh();
      const currentFeedback = document.querySelector('#syncFeedback');
      if (currentFeedback) currentFeedback.textContent = 'Agent sync is off. Your local profiles are still available.';
    }
    if (action === 'disconnect') {
      if (window.HexiGridStandalone?.isTemporarySession?.()) {
        document.querySelector('[data-auth-action="sign-out"]')?.click();
        return;
      }
      if (!isStandaloneBrowser()) await api('/api/auth/google', { method: 'DELETE' });
      else if (window.HexiGridGoogle.current()?.uid) await api('/api/agent-profile-sync', { method: 'DELETE' });
      await window.HexiGridGoogle.disconnect();
      setGoogleAccount(null);
      renderSync();
    }
  } catch (error) {
    if (feedback) feedback.textContent = error.message;
    notify(error.message, true);
  }
});

function scheduleRenderedWorkspaceSync() {
  if (state.data?.settings?.sync?.workspaceAgentProfilesEnabled) {
    const { agents, rooms, liveTranscripts, settings } = state.data;
    const revision = JSON.stringify([
      (agents || []).map(agent => [agent.id, agent.updatedAt]),
      (rooms || []).map(room => [room.id, room.name, room.archived, room.messages?.length, room.messages?.at(-1)?.id, room.workMode, room.agentWorkModes,
        room.replyChain?.requestId, room.replyChain?.controlId, room.replyChain?.status, room.replyChain?.index, room.replyChain?.currentAgentId,
        room.syncedReplyStop?.requestId, room.syncedReplyStop?.controlId,
        room.syncedReplyTransferRequest?.transferId, room.syncedReplyTransfer?.request?.transferId, room.syncedReplyProgress?.controlVersion,
        room.messages?.filter(message => message.chatApproval?.reviewId)
          .map(message => [message.id, message.chatApproval.status, Boolean(message.chatApproval.decisionRequested || message.chatApproval.remoteReviewClosed)])]),
      (liveTranscripts || []).map(record => [record.id, record.entries.length, record.entries.at(-1)?.entryId]),
      settings.assistantModel,
    ]);
    if (lastRenderedWorkspaceRevision !== undefined && lastRenderedWorkspaceRevision !== revision && !agentProfileSyncInFlight) {
      clearTimeout(agentProfileSyncTimer);
      agentProfileSyncTimer = undefined;
      nextAgentProfileSync = 0;
    }
    lastRenderedWorkspaceRevision = revision;
  } else lastRenderedWorkspaceRevision = undefined;
  scheduleAgentProfileSync();
}

window.addEventListener('hexigrid:rendered', () => {
  const panel = document.querySelector('#syncTools');
  if (panel && !panel.firstChild) renderSync();
  renderGoogleSummary();
  scheduleRenderedWorkspaceSync();
});
window.addEventListener('hexigrid:rooms-synced', scheduleRenderedWorkspaceSync);
window.addEventListener('hexigrid:saved-transcripts-changed', scheduleRenderedWorkspaceSync);
window.addEventListener('hexigrid:google-account', scheduleAgentProfileSync);
window.addEventListener('hexigrid:workspace-unlocked', scheduleAgentProfileSync);
window.addEventListener('online', scheduleAgentProfileSync);
window.addEventListener('online', retryGoogleWorkspaceOnReconnect);
window.addEventListener('offline', scheduleAgentProfileSync);
document.addEventListener('visibilitychange', scheduleAgentProfileSync);

async function initializeGoogle(status) {
  const native = window.HexiGridGoogle?.native ? window.HexiGridGoogle : null;
  if (native) {
    try {
      if (window.HexiGridPreferences?.getItem('hexigrid-android-temporary-session') === 'yes' &&
          !window.HexiGridStandalone?.isTemporarySession?.()) {
        await native.disconnect();
        window.HexiGridPreferences.setItem('hexigrid-android-temporary-session', 'no');
        window.HexiGridPreferences.setItem('hexigrid-signed-out', 'yes');
      }
      const account = await native.prepare();
      setGoogleAccount(window.HexiGridPreferences?.getItem('hexigrid-signed-out') === 'yes' ? null : account);
    }
    catch { setGoogleAccount(null); }
    document.querySelector('#authGoogle')?.classList.toggle('hidden', !native.available());
    renderSync();
    return googleAccount;
  }
  // An origin can hold a Firebase identity from a different local workspace.
  if (!status.googleLinked || isStandaloneBrowser() || !googleReady()) return null;
  const signal = AbortSignal.timeout(5000);
  try {
    const identity = (async () => {
      const account = await window.HexiGridGoogle.prepare();
      if (!account || signal.aborted) return null;
      const idToken = await window.HexiGridGoogle.idToken();
      return idToken ? { account, idToken } : null;
    })();
    const timeout = new Promise(resolve => signal.addEventListener('abort', () => resolve(null), { once: true }));
    const restored = await Promise.race([identity, timeout]);
    if (restored) {
      await api('/api/auth/google/firebase', {
        method: 'POST', body: JSON.stringify({ idToken: restored.idToken, resume: true }), signal, reportConnectivity: false
      });
    }
    setGoogleAccount(restored?.account);
  }
  catch (error) {
    setGoogleAccount(null);
    const message = error?.message || 'Google sign-in could not be completed.';
    const feedback = document.querySelector('#authFeedback');
    if (feedback) feedback.textContent = message;
    const syncFeedback = document.querySelector('#syncFeedback');
    if (syncFeedback) syncFeedback.textContent = message;
  }
  renderSync();
  return googleAccount;
}

let googleRestoration;
window.restoreHexiGridGoogle = status => googleRestoration ||= initializeGoogle(status).finally(() => { googleRestoration = null; });
