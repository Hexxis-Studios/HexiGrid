let googleAccount = null;
let agentProfileSyncInFlight = false;
let agentProfileSyncTimer;
let profileSyncAttempt;
let profileSyncAccount;
let profileSyncAttemptInteractive = false;
let queuedInteractiveProfileSync;
let nextAgentProfileSync = 0;
let lastAgentProfileSync;
let agentProfileSyncNeedsReview = false;
let workspaceSyncInFlight = false;
let lastWorkspaceSyncAt;
let pendingWorkspaceRecords = 0;
let partialSyncDetail = '';
let workspaceRecoveryIssue = '';
let workspaceSyncIssue = '';
let lastRenderedWorkspaceRevision;
let workspaceProfileRecord;
const workspaceRecordsCache = new Map();
let workspaceRecordsConflict = false;
let workspaceComputers = [];
let computerGeneration = 0;
let nextComputerRefresh = 0;
let nextComputerPublish = 0;
let computerBusy = false;

function showWorkspaceComputers(computers) {
  workspaceComputers = computers;
  const choices = document.querySelector('#workspaceHostChoices');
  if (choices && !window.HexiGridGoogle?.native) {
    choices.hidden = !computers.length;
    choices.replaceChildren(...computers.map(({ name, url, host }) => {
      const link = document.createElement('a');
      link.className = 'secondary-button full-button';
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = host ? `Open ${name} · Always-on host` : `Open ${name}`;
      link.title = url;
      return link;
    }));
  }
  window.dispatchEvent(new CustomEvent('hexigrid:workspace-computers', { detail: { computers: computers.map(item => ({ ...item })) } }));
}

function computerPreference(account) {
  return 'hexigrid.computer.' + account.uid;
}
function advertisedComputer(account) {
  try { return localStorage.getItem(computerPreference(account)) || ''; } catch { return ''; }
}
function renderWorkspaceComputer(message = '') {
  const button = document.querySelector('#workspaceComputer');
  const status = document.querySelector('#workspaceComputerStatus');
  if (!button || !status) return;
  const enabled = googleAccount?.uid && state.data?.settings?.sync?.workspaceAgentProfilesEnabled;
  const phone = window.HexiGridGoogle?.native;
  const shared = enabled && !phone && advertisedComputer(googleAccount);
  button.hidden = !enabled || !(phone || (isHostBrowser() && !isStandaloneBrowser() && (shared || state.network?.tailnet?.running)));
  button.disabled = computerBusy;
  button.textContent = phone ? 'Refresh my computers' : shared ? 'Remove this PC from my devices' : 'Show this PC on my devices';
  const choices = document.querySelector('#workspaceHostChoices');
  if (choices) choices.hidden = !enabled || phone || !choices.childElementCount;
  status.hidden = button.hidden && (!choices || choices.hidden);
  status.textContent = message || (phone ? 'Open a computer below for desktop tools. Your phone also works on its own.'
    : 'HexiGrid encrypts the shortcut on this device before syncing it. To open a computer, join its private network and sign in.');
}

async function syncComputerDirectory({ account, record, drive, checkAccount, toggle = false }) {
  const phone = window.HexiGridGoogle?.native;
  if (!phone && (!isHostBrowser() || isStandaloneBrowser())) return;
  const id = phone ? '' : advertisedComputer(account);
  const discover = phone && toggle || !toggle && Date.now() >= nextComputerRefresh;
  const publish = !phone && (toggle || id && Date.now() >= nextComputerPublish);
  if (!discover && !publish) return;
  const generation = computerGeneration;
  const check = () => {
    checkAccount();
    if (generation !== computerGeneration || googleAccount !== account || !document.querySelector('#authGate')?.classList.contains('hidden'))
      throw new Error('Unlock this workspace to refresh computers.');
  };
  const { discoverComputers, publishComputer, privateComputerUrl } = await import('/workspace-computers.mjs');
  const options = { subject: account.uid, record, drive, checkAccount: check };
  check();
  if (discover) {
    nextComputerRefresh = Date.now() + 60000;
    const computers = await discoverComputers({ ...options, localId: id, localUrl: phone ? '' : state.network?.tailnet?.url });
    check();
    showWorkspaceComputers(computers);
    if (phone) renderWorkspaceComputer(computers.length ? 'Choose your computer below.' : 'On the computer, open the private link and choose “Show this PC on my devices”.');
    else renderWorkspaceComputer();
  }
  if (!publish) return;
  // Reading other PCs must not renew this PC's shortcut on each directory refresh.
  nextComputerPublish = Date.now() + 60000;
  const removing = toggle && Boolean(id);
  const network = removing ? null : (await api('/api/network', { reportConnectivity: false })).tailnet;
  check();
  const url = network?.running && network.online && !network.unverified && !network.conflict && privateComputerUrl(network.url);
  if (!removing && !url && toggle) throw new Error('Open this computer’s private link first.');
  if (!removing && !url && (network?.statusUnavailable || !network?.online)) return;
  let host = false;
  if (url && window.hexigridHost) {
    try { host = (await window.hexigridHost.status()).enabled === true; }
    catch { /* The private link still works without a host indicator. */ }
    check();
  }
  const device = id || crypto.randomUUID();
  if (!id) localStorage.setItem(computerPreference(account), device);
  try { await publishComputer({ ...options, id: device, url: url || '', host }); }
  catch (error) {
    if (!id && advertisedComputer(account) === device) localStorage.removeItem(computerPreference(account));
    throw error;
  }
  check();
  if (removing) localStorage.removeItem(computerPreference(account));
  if (nextComputerPublish) nextComputerPublish = Date.now() + 86400000;
  renderWorkspaceComputer(removing ? 'Shortcut removed. The private link itself is unchanged.' : url ? 'This PC is listed on your synced devices.' : 'Private link closed. The shortcut is hidden.');
}

async function changeComputerDirectory() {
  if (computerBusy || !googleAccount?.uid || !state.data?.settings?.sync?.workspaceAgentProfilesEnabled) return;
  const account = googleAccount;
  const google = window.HexiGridGoogle;
  const headers = { 'x-hexigrid-agent-sync-subject': account.uid, 'x-hexigrid-workspace-profile-sync': '1' };
  const generation = computerGeneration;
  const checkAccount = () => {
    if (generation !== computerGeneration || googleAccount !== account || google.current()?.uid !== account.uid ||
        !state.data?.settings?.sync?.workspaceAgentProfilesEnabled) throw new Error('Open your synced workspace first.');
  };
  computerBusy = true;
  renderWorkspaceComputer('Updating computers…');
  try {
    await profileSyncAttempt?.catch(() => {});
    checkAccount();
    const { googleWorkspaceKeys } = await import('/google-workspace-backup.mjs');
    const record = await googleWorkspaceKeys(google, account.uid).read();
    checkAccount();
    if (!record?.fileId) throw new Error('Finish workspace sync before adding a computer.');
    const drive = await openWorkspaceProfileDrive({ account, google, headers, interactive: true, approved: true, checkAccount, managed: true });
    await syncComputerDirectory({ account, record, drive, checkAccount, toggle: true });
  } finally {
    computerBusy = false;
    const button = document.querySelector('#workspaceComputer');
    if (button) button.disabled = false;
  }
}

function setGoogleAccount(account) {
  if (googleAccount?.uid !== account?.uid) {
    window.HexiGridWorkspaceComputers?.clear();
    lastAgentProfileSync = undefined;
    lastWorkspaceSyncAt = undefined;
    if (account?.uid) window.HexiGridPreferences?.workspaceSyncTime?.(account.uid).then(saved => {
      if (saved && !lastWorkspaceSyncAt && googleAccount?.uid === account.uid) {
        lastWorkspaceSyncAt = saved;
        renderGoogleSummary();
      }
    }).catch(() => {});
    pendingWorkspaceRecords = 0;
    partialSyncDetail = '';
    agentProfileSyncNeedsReview = false;
    nextAgentProfileSync = 0;
    lastRenderedWorkspaceRevision = undefined;
    workspaceProfileRecord = undefined;
    workspaceRecordsCache.clear();
    workspaceRecordsConflict = false;
    workspaceRecoveryIssue = '';
    workspaceSyncIssue = '';
    clearTimeout(agentProfileSyncTimer);
    agentProfileSyncTimer = undefined;
  }
  googleAccount = account || null;
  renderGoogleSummary();
  window.dispatchEvent(new CustomEvent('hexigrid:google-account', { detail: { account: googleAccount } }));
}

window.HexiGridWorkspaceComputers = Object.freeze({
  list: () => workspaceComputers.map(item => ({ ...item })),
  clear() {
    ++computerGeneration;
    nextComputerRefresh = 0;
    nextComputerPublish = 0;
    if (workspaceComputers.length) showWorkspaceComputers([]);
  },
});

function googleReady() {
  const google = window.HexiGridGoogle;
  return Boolean(google && (!google.native || google.available()));
}

function renderSync() {
  const root = document.querySelector('#syncTools');
  if (!root || !state.data) return;
  const temporary = window.HexiGridStandalone?.isTemporarySession?.();
  const lock = document.querySelector('[data-auth-action="lock"]');
  if (lock) lock.hidden = Boolean(temporary);
  const localPhone = Boolean((window.HexiGridGoogle?.native || window.HexiGridStandalone?.isActive?.()) && !state.data.settings?.sync?.googleWorkspaceRestoreAvailable);
  root.dataset.localPhone = String(localPhone);
  if (localPhone && googleReady()) {
    root.innerHTML = `<div class="eyebrow">GOOGLE ACCOUNT</div>
      <h3>Open your Google workspace</h3>
      <p class="panel-copy">Lock this local workspace, then choose Personal or Shared and continue with the same Google account you use on your other devices. Your local data stays separate on this device.</p>
      <button class="primary-button" type="button" data-auth-action="lock">Lock and go to sign-in</button>`;
    return;
  }
  const connected = Boolean(googleAccount);
  const ownerLinked = state.data.settings?.auth?.googleLinked && !window.HexiGridGoogle?.native && !isStandaloneBrowser();
  root.innerHTML = `<div class="eyebrow">GOOGLE ACCOUNT</div>
    <h3>Google Drive</h3>
    <p class="panel-copy" id="googleWorkspaceStatus" role="status"></p>
    <div class="security-status">
      <span class="status-badge ${connected ? '' : 'warn'}">${connected ? 'IDENTITY CONNECTED' : 'NOT CONNECTED'}</span>
      <span>${connected ? escapeHtml(googleAccount.email || googleAccount.displayName || 'Google account connected') : googleReady() ? 'No Google setup or client ID is required from you.' : ''}</span>
    </div>
    <div class="provider-actions">
      ${connected ? '<button type="button" class="primary-button" data-google-action="workspace-sync" id="googleWorkspaceReview"></button>' : ''}
      ${googleReady() && !temporary && !(connected && (window.HexiGridGoogle?.native || window.HexiGridStandalone?.isActive?.() || ownerLinked)) ? `<button type="button" class="${connected ? 'secondary-button' : 'primary-button'}" data-google-action="connect">${connected ? 'Choose another Google account' : ownerLinked ? 'Reconnect linked Google account' : 'Continue with Google'}</button>` : ''}
      ${ownerLinked ? '<button class="secondary-button" data-google-action="switch-owner">Change Google account</button>' : ''}
      ${connected || ownerLinked ? '<button class="ghost-button" data-google-action="disconnect">Disconnect</button>' : ''}
    </div>
    <p id="syncFeedback" role="status"></p>
    ${connected ? `<details><summary>Manual backups</summary>
      <p class="panel-copy">Only manual backups need a password. Workspace sync uses its own encryption key.</p>
      <label class="editor-label">Manual backup password<input id="googleBackupPassphrase" type="password" autocomplete="off" placeholder="At least 12 characters"></label>
      <div class="provider-actions"><button class="secondary-button" data-google-action="push">Back up now</button><button class="secondary-button" data-google-action="history">Backup history</button></div>
      <p id="manualBackupFeedback" role="status"></p>
    </details>` : ''}`;
  renderGoogleSummary();
}

function renderGoogleSummary() {
  const connected = Boolean(googleAccount);
  const settings = state.data?.settings;
  const enabled = Boolean(settings?.sync?.workspaceAgentProfilesEnabled && !settings.sync.workspaceSyncDisabled);
  const offline = navigator.onLine === false;
  const busy = workspaceSyncInFlight || agentProfileSyncInFlight;
  const conflicting = workspaceRecordsConflict || agentProfileSyncNeedsReview;
  const problem = workspaceRecoveryIssue || workspaceSyncIssue;
  const issue = /storageQuotaExceeded|storage quota.*exceeded|(?:storage|drive) (?:is )?full|out of storage/i.test(problem)
    ? 'Google Drive is full. Local changes are still here. Free space in Drive and retry sync, or change the Google account on your computer.'
    : problem;
  const action = busy ? 'Syncing…' : conflicting ? 'Review workspace changes' : issue ? 'Retry workspace sync'
    : enabled ? 'Sync now' : 'Enable workspace sync';
  const unavailable = !connected && typeof window !== 'undefined' && window.HexiGridGoogle?.native && !googleReady();
  const status = unavailable ? 'Google sign-in is unavailable in this Android build. You can still use your local workspace.'
    : !connected ? 'Sign in with Google to use your workspace across devices, or use HexiGrid locally.'
    : offline ? 'Offline. Reconnect to sync. Changes stay on this device.'
    : busy ? 'Checking encrypted workspace sync…'
    : issue || (conflicting ? 'Both copies were kept. Review the edits that differ between devices.'
    : !enabled ? 'Workspace sync is off on this device. Your local changes stay here.'
    : lastWorkspaceSyncAt ? 'Your encrypted workspace syncs automatically with Google Drive.'
    : 'Your encrypted workspace syncs automatically with Google Drive. Waiting for the first successful sync on this device.');
  const waiting = typeof pendingWorkspaceRecords === 'number' ? pendingWorkspaceRecords : 0;
  const metric = document.querySelector('#syncMetric');
  if (metric) {
    metric.textContent = !connected ? 'Local only' : offline ? 'Offline' :
      conflicting ? 'Review changes' : issue ? 'Paused' : busy ? 'Syncing…' :
      !enabled ? 'Off' : waiting ? `${waiting} pending` : lastWorkspaceSyncAt ? 'Synced' : 'On';
  }
  const summary = connected && enabled && waiting && !offline && !conflicting && !issue
    ? `${waiting} saved ${waiting === 1 ? 'record is' : 'records are'} waiting for the matching agent profile. ${partialSyncDetail}HexiGrid will retry automatically when the original profile returns. A new profile with the same name cannot receive these records.`
    : status;
  const message = connected && lastWorkspaceSyncAt
    ? `${summary} ${waiting ? 'Last complete sync' : 'Last successful sync'} on this device: ${new Date(lastWorkspaceSyncAt).toLocaleString()}.` : summary;
  const providerEmpty = document.querySelector('#providerListEmpty');
  if (providerEmpty) {
    const label = connected && enabled && busy && !lastWorkspaceSyncAt
      ? 'Checking for saved connections…' : 'No saved connections yet.';
    if (providerEmpty.textContent !== label) providerEmpty.textContent = label;
  }
  const mapNotice = document.querySelector('#neuralMapSyncNotice');
  if (mapNotice) {
    const notice = !connected ? '' : offline ? 'Offline · Showing saved records.' :
      issue || conflicting ? 'Workspace sync paused · See Google Drive' :
      !enabled ? 'Workspace sync is off' : waiting ? 'Waiting for matching agent profiles · See Google Drive' :
      busy && !lastWorkspaceSyncAt ? 'Loading workspace records…' : '';
    if (mapNotice.textContent !== notice) mapNotice.textContent = notice;
    mapNotice.hidden = !notice;
  }
  const setAction = button => {
    button.dataset.googleAction = 'workspace-sync';
    button.textContent = action;
    button.disabled = busy || offline;
    button.hidden = false;
  };
  const detail = document.querySelector('#googleWorkspaceStatus');
  if (detail && detail.textContent !== message) detail.textContent = message;
  const progress = document.querySelector('#mobileWorkspaceProgress');
  if (progress) progress.hidden = !(connected && window.HexiGridGoogle?.native && busy && !offline &&
    settings?.sync?.googleWorkspaceRestoreAvailable && !lastWorkspaceSyncAt && !issue && !conflicting);
  const review = document.querySelector('#googleWorkspaceReview');
  if (connected && review) setAction(review);
  const badge = document.querySelector('#googleSummaryBadge');
  const copy = document.querySelector('#googleSummaryCopy');
  const button = document.querySelector('#googleSummaryButton');
  if (!badge || !copy || !button) return;
  button.disabled = false;
  if (typeof window !== 'undefined' && (window.HexiGridGoogle?.native || window.HexiGridStandalone?.isActive?.()) && googleReady() && !state.data?.settings?.sync?.googleWorkspaceRestoreAvailable) {
    badge.textContent = 'LOCAL WORKSPACE';
    badge.classList.toggle('warn', false);
    copy.textContent = 'Lock this workspace, choose Personal or Shared, then Continue with Google. Your local data stays on this device.';
    delete button.dataset.action;
    delete button.dataset.googleAction;
    button.dataset.authAction = 'lock';
    button.hidden = false;
    button.textContent = 'Lock and go to sign-in';
    return;
  }
  delete button.dataset.authAction;
  badge.textContent = connected ? 'IDENTITY CONNECTED' : unavailable ? 'LOCAL ONLY' : 'OPTIONAL';
  badge.classList.toggle('warn', !connected);
  copy.textContent = message;
  if (connected) {
    delete button.dataset.action;
    setAction(button);
  } else if (googleReady()) {
    button.hidden = false;
    delete button.dataset.action;
    button.dataset.googleAction = 'connect';
    button.textContent = 'Continue with Google';
  } else {
    button.hidden = true;
    delete button.dataset.googleAction;
    delete button.dataset.action;
  }
}

async function connectGoogle({ unlock = false, force = false, openWorkspace = false, temporary } = {}) {
  if (!googleReady()) throw new Error(window.HexiGridGoogle?.native
    ? 'Google sign-in is unavailable in this Android build.'
    : 'Google sign-in did not load. Check the internet connection and reload HexiGrid.');
  const account = await window.HexiGridGoogle.connect({ force: force || !window.HexiGridGoogle.native, openWorkspace, ...(temporary === undefined ? {} : { temporary }) });
  if (!account) return null;
  if (!isStandaloneBrowser()) {
    try {
      const idToken = await window.HexiGridGoogle.idToken();
      if (!idToken) throw new Error('Google did not finish sign-in. Choose your account again.');
      if (window.HexiGridGoogle.current()?.uid !== account.uid) throw new Error('The Google account changed. Sign in again.');
      const result = await api('/api/auth/google/firebase', { method: 'POST', body: JSON.stringify({ idToken, linkOnly: !unlock }) });
      if (window.HexiGridGoogle.current()?.uid !== account.uid) throw new Error('The Google account changed. Sign in again.');
      if (!unlock && result?.auth?.authenticated && state.data?.settings?.auth) {
        state.data.settings.auth.googleLinked = result.auth.googleLinked;
        state.data.settings.auth.localPasscode = result.auth.localPasscode;
      }
    } catch (error) {
      setGoogleAccount(null);
      if (error.status === 403 && /not the owner linked to this workspace/i.test(error.message)) {
        const status = !unlock && await api('/api/auth/status', { reportConnectivity: false }).catch(() => null);
        if (status?.authenticated && status.googleLinked && !status.paired && state.data?.settings && isHostBrowser()) {
          state.data.settings.auth = { ...state.data.settings.auth, googleLinked: true, localPasscode: status.localPasscode };
          error.message = 'This workspace is linked to a different Google account. Choose Change Google account to switch, or reconnect the original account.';
        } else {
          error.message = 'Sign in with the Google account already linked to this workspace. To switch accounts, unlock the original workspace on its computer, then open Connections → Google Drive → Change Google account.';
        }
      }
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

window.resumeHexiGridGoogleWorkspace = (account, options) => resumeGoogleWorkspace(account, options);

async function resumeGoogleWorkspace(account, { interactive = true, reportProgress, replaceExisting = false } = {}, checkedRecord) {
  const google = window.HexiGridGoogle;
  if (google.current()?.uid !== account.uid) throw new Error('The Google account changed.');
  if (workspaceRecovery?.uid === account.uid) return workspaceRecovery.operation;
  const operation = (async () => {
    if (navigator.onLine === false) throw new Error('Reconnect to the internet to open your saved workspace.');
    const { googleWorkspaceKeys, cacheImportedGoogleWorkspaceRoot } = await import('/google-workspace-backup.mjs');
    const record = checkedRecord ?? await googleWorkspaceKeys(google, account.uid).read();
    if (!record) return false;
    if (!record.fileId) throw new Error('Your first workspace sync is still pending. Your local data is safe.');
    // A UID-bound browser download never opens a consent window on its own.
    // Reuse the same-account grant or renew it from the user's restore action.
    if (interactive && !google.native) {
      await google.openAgentProfileDrive({ uid: account.uid, interactive: true, managed: true });
      if (googleAccount?.uid !== account.uid || google.current()?.uid !== account.uid) throw new Error('The Google account changed.');
    }
    reportProgress?.('Downloading your encrypted workspace…');
    const envelope = await google.downloadBackup(record.fileId, { uid: account.uid, interactive, onProgress: ({ received, total }) => {
      if (total) reportProgress?.(`Downloading your encrypted workspace… ${Math.floor(received / total * 100)}%`);
    } });
    if (googleAccount?.uid !== account.uid || google.current()?.uid !== account.uid) throw new Error('The Google account changed.');
    reportProgress?.('Opening your workspace on this device…');
    const payload = { envelope, passphrase: record.key, googleWorkspace: true, googleWorkspaceFileId: record.fileId,
      ...(replaceExisting ? { confirmReplace: true, approved: true } : {}) };
    // The phone owns both ends of this call. Avoid serializing the entire
    // encrypted file twice and constructing a second, unused UI snapshot.
    const restored = google.native && window.HexiGridStandalone?.isActive?.()
      ? await window.HexiGridStandalone.request('/api/backup/import', { method: 'POST', workspaceImport: payload })
      : await api('/api/backup/import', { method: 'POST', reportConnectivity: false, body: JSON.stringify(payload) });
    if (restored.workspaceRecordBase && googleAccount?.uid === account.uid && google.current()?.uid === account.uid) {
      cacheImportedGoogleWorkspaceRoot(workspaceRecordsCache, record.fileId, restored.workspaceRecordBase);
    }
    return true;
  })();
  workspaceRecovery = { uid: account.uid, operation };
  try { return await operation; }
  finally { if (workspaceRecovery?.operation === operation) workspaceRecovery = undefined; }
}

async function enableGoogleWorkspaceSync() {
  if (workspaceSyncInFlight) return;
  const google = window.HexiGridGoogle;
  const account = googleAccount;
  if (!account?.uid) return;
  if (!state.data.settings?.auth?.googleLinked && !state.data.settings?.sync?.googleWorkspaceRestoreAvailable) {
    throw new Error('Open this account’s workspace before enabling sync.');
  }
  workspaceSyncInFlight = true;
  renderGoogleSummary();
  try {
    if (navigator.onLine === false) throw new Error('Reconnect to the internet to sync your workspace.');
    const checkAccount = () => {
      if (googleAccount !== account || google.current()?.uid !== account.uid) {
        throw new Error('The Google account changed. Choose the linked account and retry workspace sync.');
      }
    };
    checkAccount();
    const { googleWorkspaceKeys } = await import('/google-workspace-backup.mjs');
    const keys = googleWorkspaceKeys(google, account.uid);
    let record = await keys.read();
    checkAccount();
    if (record?.fileId) {
      await window.finishHexiGridGoogleSetup(account, { enableSync: true });
      return;
    }
    if (state.data.settings.sync?.workspaceAgentProfilesEnabled || state.data.settings.sync?.workspaceSyncTracked) {
      throw new Error('Google could not find this device’s saved workspace. Check the linked account before retrying. Your local data is safe.');
    }
    const drive = await google.openAgentProfileDrive({ uid: account.uid, interactive: true, managed: true });
    checkAccount();
    // A browser OAuth result can include an access token even when the owner
    // declined Drive. Verify appData access before creating a key or exporting.
    if (!google.native) {
      await drive.listRevisions();
      checkAccount();
    }
    workspaceRecoveryIssue = '';
    record ||= await keys.create();
    checkAccount();
    const theme = document.documentElement.dataset.theme;
    const { envelope, fingerprint } = await api('/api/backup/export', { method: 'POST',
      body: JSON.stringify({ passphrase: record.key, theme, googleWorkspace: true, approved: true }) });
    checkAccount();
    const fileId = await drive.uploadWorkspaceBackup(envelope);
    checkAccount();
    const published = await keys.publish(record, fileId);
    checkAccount();
    workspaceProfileRecord = { uid: account.uid, expires: Date.now() + 5 * 60_000, record: published };
    await api('/api/workspace-sync', { method: 'PUT', reportConnectivity: false,
      body: JSON.stringify({ fileId, fingerprint, expectedFileId: null }) });
    await refresh({ afterWrite: true });
    checkAccount();
    const synced = await startGoogleAgentProfileSync(true, published);
    if (synced?.status === 'synced' && ['synced', 'in-sync'].includes(synced.workspaceRecordsStatus)) notify('Your workspace is synced.');
  } catch (error) {
    if (googleAccount === account) workspaceRecoveryIssue = error.message;
    throw error;
  } finally {
    workspaceSyncInFlight = false;
    renderGoogleSummary();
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
  const feedback = document.querySelector('#manualBackupFeedback');
  if (feedback) feedback.textContent = 'Loading backup history…';
  const files = await window.HexiGridGoogle.listBackups();
  if (!files.length) {
    if (feedback) feedback.textContent = 'No manual backups yet. Automatic workspace sync is separate.';
    return;
  }
  if (feedback) feedback.textContent = '';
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
  checkManualBackup(envelope);
  await approvedRequest('/api/backup/import', { method: 'POST', body: JSON.stringify({ envelope, passphrase, confirmReplace: true,
    ...(isStandaloneBrowser() ? { approved: true } : {}),
  }) }, 'Restore this encrypted Google backup and pause imported automation for review?');
  clearPreparedBackup();
  notify('Encrypted Google backup restored.');
  await refresh({ afterWrite: true });
}

function workspaceCanSyncProfiles(settings) {
  const sync = settings?.sync;
  return Boolean(!sync?.workspaceSyncDisabled && !sync?.canRestoreGoogleWorkspace && !sync?.canOpenGoogleWorkspace &&
    (sync?.googleWorkspaceRestoreAvailable || (settings?.auth?.googleLinked && (sync?.workspaceSyncTracked || sync?.workspaceAgentProfilesEnabled))));
}

function canAutoSyncAgentProfiles() {
  const settings = state.data?.settings;
  return Boolean(!settings?.sync?.workspaceSyncDisabled && !workspaceSyncInFlight && googleAccount?.uid &&
    (workspaceCanSyncProfiles(settings) || (settings?.sync?.agentProfilesEnabled && settings.approvalPolicy !== 'ask')) &&
    !document.hidden && navigator.onLine !== false &&
    document.querySelector('#authGate')?.classList.contains('hidden'));
}

function scheduleAgentProfileSync() {
  if (!canAutoSyncAgentProfiles()) {
    lastAgentProfileSync = undefined;
    clearTimeout(agentProfileSyncTimer);
    agentProfileSyncTimer = undefined;
    nextAgentProfileSync = 0;
    return;
  }
  if (agentProfileSyncTimer !== undefined || agentProfileSyncInFlight) return;
  agentProfileSyncTimer = setTimeout(async () => {
    agentProfileSyncTimer = undefined;
    nextAgentProfileSync = Date.now() + (state.data?.settings?.sync?.workspaceAgentProfilesEnabled ? 30_000 : 5 * 60_000);
    try { await startGoogleAgentProfileSync(false); }
    catch { /* Manual sync can renew access and report actionable errors. */ }
    finally { scheduleAgentProfileSync(); }
  }, Math.max(2_000, nextAgentProfileSync - Date.now()));
}

// Keep the earliest pending check during bursts of edits. If an edit arrives
// during a transfer, its completion will schedule one more pass.
function requestWorkspaceSyncSoon() {
  if (!state.data?.settings?.sync?.workspaceAgentProfilesEnabled) return;
  if (nextAgentProfileSync) {
    nextAgentProfileSync = 0;
    clearTimeout(agentProfileSyncTimer);
    agentProfileSyncTimer = undefined;
  }
  scheduleAgentProfileSync();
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
      if (result.status !== 'waiting' && result.status !== 'connecting') throw new Error(result.error || 'Google authorization expired. Choose Retry workspace sync in Connections → Google Drive.');
    }
  }
  const actions = ['listRevisions', 'readRevision', 'reserveRevision', 'publishRevision'];
  if (headers['x-hexigrid-workspace-profile-sync'] === '1') {
    actions.push('downloadWorkspaceBackup', 'uploadWorkspaceRecords', 'discardWorkspaceRecords', 'listComputers', 'saveComputer');
  }
  return Object.fromEntries(actions.map(action => [
    action, (id, envelope) => request(action, action === 'uploadWorkspaceRecords' ? { envelope: id } : { id, envelope }).then(reply => reply.result),
  ]));
}

async function openWorkspaceProfileDrive({ account, google, headers, interactive, approved, checkAccount, managed }) {
  const browser = () => google.openAgentProfileDrive({ uid: account.uid, interactive, managed });
  if (!state.data?.settings?.sync?.desktopAgentDrive) return browser();
  if (!managed) return openDesktopAgentDrive({ headers, interactive, approved, checkAccount });
  try {
    return await openDesktopAgentDrive({ headers, interactive: false, approved, checkAccount });
  } catch (error) {
    if (error.body?.code !== 'GOOGLE_DRIVE_CONSENT') throw error;
    // Reuse Drive access already granted during Google sign-in. The desktop
    // grant can still provide background access after the browser token expires.
    try { return await google.openAgentProfileDrive({ uid: account.uid, interactive: false, managed: true }); }
    catch {
      checkAccount();
      if (!interactive) throw error;
      return openDesktopAgentDrive({ headers, interactive, approved, checkAccount });
    }
  }
}

async function syncGoogleWorkspaceRecords({ account, google, checkAccount, drive, interactive, profilesPending = false, onCommit, showChanges, onDetails }) {
  const { googleWorkspaceKeys, googleWorkspaceRecordCloud, synchronizeGoogleWorkspaceRecords, synchronizeGoogleChatEdits, portableAgentLink } = await import('/google-workspace-backup.mjs');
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
    commit: async body => {
      checkAccount();
      // Large binary attachments are already immutable strings on Android.
      // Keep them out of the JSON document when both endpoints are in-process.
      const handoff = google?.native && window.HexiGridStandalone?.isActive?.() && body.mediaData;
      const saved = await api(route, { method: 'PUT', reportConnectivity: false,
        ...(handoff ? { workspaceChanges: body } : { body: JSON.stringify(body) }) });
      checkAccount();
      onCommit?.(body.changes.length);
      return saved;
    },
  };
  const cloud = googleWorkspaceRecordCloud({ keys, record, drive, subject: account.uid, cache: workspaceRecordsCache, checkAccount });
  const review = interactive ? async conflicts => {
    if (conflicts.some(item => item.key.startsWith('agent-link:') &&
        (!portableAgentLink(item.local) || !portableAgentLink(item.remote)))) {
      throw new Error('A paired connection could not be verified. Keep the original pairing and check Paired agents on the computer where it was connected. No connection was replaced.');
    }
    const preview = (key, value, conflict) => {
      if (key.startsWith('chat:')) {
        const other = conflict.local === value ? conflict.remote : conflict.local;
        const details = [];
        if (value.archived !== other?.archived) details.push(value.archived ? 'Archived' : 'Active');
        if (JSON.stringify(value.agentIds) !== JSON.stringify(other?.agentIds)) {
          const members = (value.agentIds || []).map(id => {
            const agent = state.data?.agents?.find(item => item.id === id);
            return (agent?.name || 'Agent') + ' …' + id.slice(-6);
          });
          details.push(members.length ? 'Members: ' + members.join(', ') : 'No agents');
        }
        if (value.description !== other?.description) details.push(value.description?.slice(0, 160) || 'No description');
        if (value.createdAt !== other?.createdAt) details.push('Created ' + value.createdAt);
        return [...details, value.name].filter(Boolean).join(' · ');
      }
      if (key.startsWith('agent-link:')) {
        const link = portableAgentLink(value);
        return [link.identity.name, link.status, link.trustLevel, link.selfManagementEnabled ? 'self-management on' : 'self-management off',
          link.capabilities.join(', ') || 'no permissions'].join(' · ');
      }
      if (key === 'profile-photo:owner' || key.startsWith('agent-photo:')) return value.image ? 'Saved photo' : 'Removed photo';
      if (key.startsWith('agent-wake-email:')) return value.inbox || 'No inbox';
      if (key.startsWith('agent-skill:')) {
        const latest = value.revisions.at(-1);
        return `${latest.name} · Revision ${latest.revision} · ${latest.at}`;
      }
      if (key.startsWith('linked-media:')) return `${value.title} · Revision ${value.revision}`;
      if (value.sha256 && value.size) return `${value.size.toLocaleString()} bytes · SHA-256 ${value.sha256.slice(0, 12)}…`;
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
    const fields = conflicts.map(item => ({ label: labels[item.key] || item.local?.prompt || (item.key.startsWith('avatar:') ? 'Agent avatar' : item.key.startsWith('image:') ? 'Saved image' : '') || item.local?.path || item.remote?.path ||
        (item.key.startsWith('voice:') ? `${state.data?.agents?.find(agent => agent.id === item.key.slice(6))?.name || 'Agent'} voice` : '') ||
        (item.key.startsWith('codex-route:') ? `${state.data?.agents?.find(agent => agent.id === item.key.slice('codex-route:'.length))?.name || 'Agent'} Codex connection` : '') ||
        (item.key.startsWith('provider-route:') ? `${state.data?.agents?.find(agent => agent.id === item.key.slice('provider-route:'.length))?.name || 'Agent'} provider model` : '') ||
        (item.key.startsWith('work-mode:') ? `${state.data?.agents?.find(agent => agent.id === item.key.split(':')[2])?.name || 'Agent'} work mode · ${state.data?.rooms?.find(room => room.id === item.key.split(':')[1])?.name || 'Chat'}` : '') ||
        ({ chat: 'Chat details', message: 'Saved message', note: 'Owner note', provider: 'Provider configuration', scope: 'Chat Memory project',
          'map-type': 'Neural Map node type', 'agent-file': 'Agent attachment', 'linked-media': 'Agent creation',
          'profile-photo': 'Profile photo', 'agent-photo': 'Agent photo', 'agent-skill': 'Agent skill', 'agent-wake-email': 'Agent inbox',
          'agent-link': 'Paired connection', transcript: 'Saved call transcript', 'folder-review': 'Project folder request', 'folder-decision': 'Project folder decision' })[item.key.split(':')[0]] || 'Workspace record',
      required: true, placeholder: 'Choose a version',
      description: item.local == null || item.remote == null
        ? `Missing ${item.local == null ? 'on this device' : 'from Google Drive'}. Choose the saved copy to restore it, or cancel to leave sync paused for this change.` : '',
      options: [item.local && { value: 'local', label: `This device · ${preview(item.key, item.local, item)}` },
        item.remote && { value: 'remote', label: `Google Drive · ${preview(item.key, item.remote, item)}` }].filter(Boolean) }));
    const choices = new Map();
    const pageSize = 40;
    for (let start = 0; start < fields.length; start += pageSize) {
      checkAccount();
      const page = fields.slice(start, start + pageSize);
      const selected = await window.hexigridModal({ title: 'Review workspace edits',
        message: 'Choose which version to keep on both devices. Cancel to keep the copies separate. No selections are applied until the last page.',
        accept: start + page.length === fields.length ? 'Sync selected versions' : 'Continue',
        fields: page,
      });
      if (!selected) return null;
      page.forEach((_, index) => choices.set(conflicts[start + index].key, selected[index]));
    }
    checkAccount();
    return choices;
  } : undefined;
  // An unresolved review must keep its original base. A previous full attempt
  // may already have published, so read the latest head before merging titles.
  const syncChatEdits = async () => {
    checkAccount();
    const latest = await keys.read();
    checkAccount();
    if (!latest?.fileId) return;
    const partial = await synchronizeGoogleChatEdits({
      local: { read: () => api(route, { reportConnectivity: false }), commit: local.commit },
      cloud: googleWorkspaceRecordCloud({ keys, record: latest, drive, subject: account.uid, cache: workspaceRecordsCache, checkAccount }),
    });
    checkAccount();
    if (partial.applied) await refresh({ afterWrite: true });
  };
  if (profilesPending) {
    await syncChatEdits();
    return 'profiles-pending';
  }
  let result;
  try {
    result = await synchronizeGoogleWorkspaceRecords({ local, cloud, review });
  } catch (error) {
    if (error.status === 409) await syncChatEdits();
    throw error;
  }
  checkAccount();
  workspaceRecordsConflict = result.status === 'conflict';
  onDetails?.(result);
  if (workspaceRecordsConflict) await syncChatEdits();
  checkAccount();
  // A slow computer directory must not delay showing an already committed
  // chat or project on the phone. Keep the directory inside the sync guard.
  if (google?.native && !workspaceRecordsConflict && showChanges) {
    await showChanges();
    checkAccount();
  }
  if (drive?.listComputers && !computerBusy && document.querySelector('#authGate')?.classList.contains('hidden')) {
    try { await syncComputerDirectory({ account, record, drive, checkAccount }); }
    catch {
      checkAccount();
      renderWorkspaceComputer('Could not refresh computer shortcuts. Your workspace can still sync.');
    }
  }
  return result.datedMemoryConflicts ? 'dated-memory-conflict' : result.awaitingProfile ? 'profile-needed' : result.status;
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
    if (googleAccount !== account || google.current()?.uid !== account.uid) throw new Error('The Google account changed. Check the account in Connections → Google Drive.');
  };
  const local = {
    read: () => api(route, { headers, reportConnectivity: false }),
    write: body => {
      checkAccount();
      return api(route, { method: 'PUT', headers, body: JSON.stringify(body), reportConnectivity: false });
    },
  };
  agentProfileSyncInFlight = true;
  renderGoogleSummary();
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
    if (!managed && state.data?.settings?.sync?.workspaceAgentProfilesEnabled) {
      workspaceSyncIssue = 'The saved workspace could not be found. Check the linked Google account and retry workspace sync.';
      return;
    }
    if (!managed && !interactive && (!state.data?.settings?.sync?.agentProfilesEnabled || state.data.settings.approvalPolicy === 'ask')) return;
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
    const drive = await openWorkspaceProfileDrive({ account, google, headers, interactive, approved, checkAccount, managed });
    checkAccount();
    workspaceSyncIssue = '';
    feedback('Syncing encrypted agent profiles…');
    const cloud = Object.fromEntries(['listRevisions', 'readRevision', 'reserveRevision', 'publishRevision'].map(method => [method, (...args) => {
      checkAccount();
      return drive[method](...args);
    }]));
    const { synchronizeAgentProfiles } = await import('/agent-profile-sync.mjs');
    const result = await synchronizeAgentProfiles({ local, cloud, subject: account.uid, passphrase, managed,
      enable: approved && !current.enabled, approved,
      ...(managed && { readInitialProfiles: async () => {
        checkAccount();
        const envelope = await drive.downloadWorkspaceBackup(workspaceRecord.fileId);
        const snapshot = await window.HexiGridBrowserCrypto.decryptWithPassphrase(envelope, passphrase, 'google-workspace');
        checkAccount();
        if (snapshot.settings?.auth?.googleSubject !== account.uid || !Array.isArray(snapshot.agents)) {
          throw new Error('The original workspace backup doesn’t match this Google account.');
        }
        return snapshot.agents;
      } }),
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
      if (managed && current.enabled) await syncGoogleWorkspaceRecords({ account, google, checkAccount, drive, interactive: false, profilesPending: true });
      return result;
    }
    let saved = true;
    if (remember && result.local) {
      saved = await api(keyRoute, { method: 'PUT', headers, reportConnectivity: false,
        body: JSON.stringify({ expectedVersion: result.local.version, approved: true, passphrase }),
      }).then(() => true, () => false);
    }
    if (interactive || result.local?.version !== current.version) await refresh({ afterWrite: true });
    checkAccount();
    feedback(managed ? 'Syncing workspace records…' : !saved ? 'Agent profiles synced. This device could not save the sync password for next time.'
      : result.status === 'local-edits-pending' ? 'Profiles synced. A local edit is still waiting to sync.' : 'Agent profiles synced.');
    let workspaceRecordsStatus;
    if (managed) {
      try {
        let workspaceChanged = false;
        const onCommit = count => { workspaceChanged ||= !google.native || count > 0; };
        const showChanges = async () => {
          if (!workspaceChanged) return;
          await refresh({ afterWrite: true });
          checkAccount();
          if (state.activeView === 'neural') scheduleNeuralRecordRefresh();
          if (state.activeView === 'workspace') await loadWorkspace(state.workspaceFolder);
          if (state.activeView === 'dimensions') void window.HexiGridDimensions?.refreshLibrary();
          workspaceChanged = false;
        };
        let keptModels = [], waiting = 0, waitingTypes = '';
        const status = workspaceRecordsStatus = await syncGoogleWorkspaceRecords({ account, google, checkAccount, drive, interactive, onCommit, showChanges,
          onDetails: ({ keptDeviceModels, awaitingProfile, waitingByType }) => {
            waitingTypes = Object.entries(waitingByType || {}).filter(([, count]) => count > 0)
              .map(([type, count]) => `${type} (${count})`).join(', ');
            keptModels = keptDeviceModels || [];
            waiting = awaitingProfile || 0;
          } });
        checkAccount();
        if (!status) throw new Error('The saved Google workspace was unavailable. Retry workspace sync.');
        workspaceRecoveryIssue = '';
        // A render during refresh must see a complete result, including its time.
        // Keep the previous successful result on conflict or a pending local edit.
        const completed = result.status === 'synced' && ['synced', 'in-sync', 'profile-needed'].includes(status);
        if (completed) {
          pendingWorkspaceRecords = waiting;
          partialSyncDetail = waiting ? (waitingTypes ? `Still in Drive — ${waitingTypes}. ` : '') +
            `Other records synced at ${new Date().toLocaleString()}. ` : '';
          if (!waiting) {
            lastWorkspaceSyncAt = Date.now();
            void window.HexiGridPreferences?.workspaceSyncTime?.(account.uid, lastWorkspaceSyncAt).catch(() => {});
          }
          renderGoogleSummary();
        }
        // Pending historical profiles can report the same warning on every
        // poll. Only a successful local commit needs another full UI snapshot.
        if (workspaceChanged && status !== 'conflict') await showChanges();
        if (status === 'conflict') feedback('Both copies were kept. Review the records that changed on both devices.');
        else if (status === 'dated-memory-conflict') {
          workspaceSyncIssue = 'Memory histories differ. Both copies were kept. Review Neural Map on both devices before relying on synced memories.';
          feedback(workspaceSyncIssue);
        }
        else if (result.status === 'local-edits-pending') feedback('A local profile edit is still waiting to sync.');
        else if (completed) {
          checkAccount();
          const notes = [];
          if (waiting) notes.push(waiting === 1 ? 'One saved record is waiting for its original agent profile.' :
            `${waiting} saved records are waiting for their original agent profiles.`);
          if (waiting && waitingTypes) notes.push(`Still in Drive — ${waitingTypes}. Other records can still sync.`);
          if (keptModels.length) {
            const label = keptModels.length === 1 ? state.data?.agents?.find(a => a.id === keptModels[0])?.name || 'One agent' : keptModels.length + ' agents';
            notes.push(`${label} kept the connection on this device. Drive model settings are unchanged.`);
          }
          feedback(waiting ? notes.join(' ') + ' HexiGrid will retry automatically.' :
            notes.length ? 'Workspace synced. ' + notes.join(' ') : 'Workspace records and agent profiles synced.');
        }
      } catch (error) {
        checkAccount();
        workspaceSyncIssue = `Workspace sync is paused. ${error.message}`;
        feedback(workspaceSyncIssue);
        if (interactive) throw error;
      }
    }
    return { ...result, workspaceRecordsStatus };
  } catch (error) {
    if (googleAccount !== account || google.current()?.uid !== account.uid) return;
    if (!interactive && !canAutoSyncAgentProfiles()) return;
    const code = error.body?.code || error.code;
    if (code === 'GOOGLE_DRIVE_CONSENT' || code === 'GOOGLE_DRIVE_CONSENT_REQUIRED' ||
        /Google Drive (?:access is required|authorization is required|needs approval)/i.test(error.message)) {
      workspaceSyncIssue = 'Google Drive needs permission on this device. Choose Retry workspace sync and confirm the same account.';
    } else if (code === 'GOOGLE_DRIVE_FULL' || /storageQuotaExceeded|Google Drive is full/i.test(error.message)) {
      workspaceSyncIssue = 'Google Drive is full. Free space and retry workspace sync.';
    } else if (interactive) throw error;
    else workspaceSyncIssue = 'Automatic sync is paused. Your local changes are saved. HexiGrid will retry.';
    feedback(workspaceSyncIssue);
    if (interactive) throw error;
  } finally { agentProfileSyncInFlight = false; renderGoogleSummary(); }
}

function startGoogleAgentProfileSync(interactive, record) {
  const account = googleAccount;
  if (profileSyncAttempt) {
    if (profileSyncAccount !== account) {
      return profileSyncAttempt.catch(() => undefined).then(() => {
        if (account === googleAccount) return startGoogleAgentProfileSync(interactive, record);
      });
    }
    if (!interactive || profileSyncAttemptInteractive) return profileSyncAttempt;
    if (queuedInteractiveProfileSync?.account !== account) {
      const active = profileSyncAttempt;
      const attempt = active.catch(() => undefined)
        .then(() => account === googleAccount ? startGoogleAgentProfileSync(true, record) : undefined)
        .finally(() => { if (queuedInteractiveProfileSync?.attempt === attempt) queuedInteractiveProfileSync = undefined; });
      queuedInteractiveProfileSync = { account, attempt };
    }
    return queuedInteractiveProfileSync.attempt;
  }
  if (!interactive && queuedInteractiveProfileSync?.account === account) return queuedInteractiveProfileSync.attempt;
  profileSyncAccount = account;
  profileSyncAttemptInteractive = interactive;
  const attempt = syncGoogleAgentProfiles(interactive, record);
  profileSyncAttempt = attempt.finally(() => {
    if (profileSyncAttempt === tracked) {
      // Back off from completion on slow devices. Local edits reset the timer
      // to zero and still get an immediate follow-up.
      if (nextAgentProfileSync && (pendingWorkspaceRecords || workspaceSyncIssue || workspaceRecordsConflict || agentProfileSyncNeedsReview || window.HexiGridGoogle?.native)) {
        nextAgentProfileSync = Math.max(nextAgentProfileSync, Date.now() + 30_000);
      }
      profileSyncAttempt = undefined;
      profileSyncAccount = undefined;
      profileSyncAttemptInteractive = false;
      scheduleAgentProfileSync();
    }
  });
  const tracked = profileSyncAttempt;
  return tracked;
}

window.flushHexiGridTemporaryGoogleWorkspace = async () => {
  if (!window.HexiGridStandalone?.isTemporarySession?.()) return true;
  try {
    await profileSyncAttempt;
    const synced = await startGoogleAgentProfileSync(false);
    return synced?.status === 'synced' && ['synced', 'in-sync', 'profile-needed'].includes(synced.workspaceRecordsStatus);
  } catch { return false; }
};

window.finishHexiGridGoogleSetup = async (account, options = {}) => {
  if (options.interactive === false && !state.data?.settings) return false;
  const sync = state.data?.settings?.sync;
  const linked = googleAccount;
  const sameAccount = () => account?.uid && linked === googleAccount && account.uid === linked?.uid &&
    window.HexiGridGoogle?.current()?.uid === account.uid;
  if (!sameAccount() || (sync?.workspaceSyncDisabled && !options.enableSync)) return false;
  const workspaceSignIn = options.workspaceSignIn && options.interactive !== false;
  const localWorkspace = sync?.workspaceSyncTracked === false && !sync.canOpenGoogleWorkspace;
  if (localWorkspace && !workspaceSignIn && !options.enableSync) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const message = 'Reconnect to the internet to open your saved Google workspace.';
    const feedback = document.querySelector('#syncFeedback');
    if (feedback) feedback.textContent = message;
    throw new Error(message);
  }
  try {
    const { googleWorkspaceKeys } = await import('/google-workspace-backup.mjs');
    const record = await googleWorkspaceKeys(window.HexiGridGoogle, account.uid).read();
    if (!sameAccount()) return false;
    if (localWorkspace && (record?.fileId || state.data.settings.auth?.localPasscode)) {
      const destination = account.email || 'this Google account';
      const message = record?.fileId
        ? `This device has a separate workspace. Combine its changes with the encrypted workspace for ${destination}? You can review conflicting edits.`
        : `This device has a local workspace. Sync its contents to ${destination} using encrypted Google Drive storage?`;
      if (!await userConfirm('Sync this local workspace?', message, 'Sync workspace') || !sameAccount()) return false;
    }
    if (!record?.fileId) {
      if (options.interactive === false) return false;
      // Only a workspace sign-in may start the first desktop upload. The
      // account-bound Drive grant is required before the export can run.
      if (!workspaceSignIn && !window.HexiGridGoogle.native && !window.HexiGridStandalone?.isTemporarySession?.()) return false;
      await enableGoogleWorkspaceSync();
      return true;
    }
    let restored = false;
    if (sync?.canRestoreGoogleWorkspace || sync?.canOpenGoogleWorkspace) {
      try {
        restored = window.HexiGridGoogle.native
          ? await resumeGoogleWorkspace(account, options, record)
          : await window.resumeHexiGridGoogleWorkspace(account, options);
      } catch (error) {
        // Files may exist even when the database looks empty. Keep them
        // separate unless the owner explicitly chooses to combine the copies.
        if (error.body?.code !== 'WORKSPACE_HAS_LOCAL_DATA') throw error;
        if (!options.enableSync || !await userConfirm('Sync this local workspace?',
          'Local files were found on this device. Combine changes with your encrypted Google workspace?', 'Sync workspace')) {
          workspaceRecoveryIssue = 'Local files were kept separate. Review workspace sync to combine your changes.';
          renderGoogleSummary();
          return false;
        }
      }
    }
    if (!sameAccount()) return false;
    const feedback = document.querySelector('#syncFeedback');
    if (workspaceRecoveryIssue && feedback?.textContent === workspaceRecoveryIssue) feedback.textContent = '';
    workspaceRecoveryIssue = '';
    if (restored) {
      if (record) workspaceProfileRecord = { uid: account.uid, expires: Date.now() + 5 * 60_000, record };
      if (await refresh({ afterWrite: true }) === false) throw new Error('Your backup opened, but the workspace could not load. Please retry.');
    }
    else renderGoogleSummary();
    if (!sameAccount()) return false;
    let result;
    try {
      const openDuringSync = restored && window.HexiGridGoogle.native && options.reportProgress && options.interactive !== false;
      if (openDuringSync) nextAgentProfileSync = Date.now() + 30_000;
      const incremental = startGoogleAgentProfileSync(options.interactive !== false, record);
      // The phone has verified, imported and rendered the owner's snapshot.
      // Keep the incremental pass tracked by the usual sync and sign-out guards.
      if (openDuringSync) {
        void incremental.catch(error => {
          if (!sameAccount()) return;
          workspaceSyncIssue ||= error.message || 'Workspace sync is paused. Retry from Workspace sync.';
          renderGoogleSummary();
          const notice = document.querySelector('#syncFeedback');
          if (notice) notice.textContent = workspaceSyncIssue;
        });
        return true;
      }
      result = await incremental;
    } catch (error) {
      // A valid encrypted restore can be opened even if a later incremental
      // change needs review. Leave the checkpoint and sign-out guard intact.
      if (!restored || !sameAccount() || error.status !== 409 || !workspaceSyncIssue) throw error;
      renderGoogleSummary();
      return true;
    }
    if (!sameAccount()) return false;
    if (result?.status === 'conflict' || result?.workspaceRecordsStatus === 'conflict') {
      renderGoogleSummary();
      const feedback = document.querySelector('#syncFeedback');
      if (feedback) feedback.textContent = 'Some workspace records changed on both devices and need review.';
      return restored;
    }
    return restored || ['synced', 'in-sync'].includes(result?.status);
  } catch (error) {
    if (sameAccount()) {
      workspaceRecoveryIssue = error.message;
      renderGoogleSummary();
      const feedback = document.querySelector('#syncFeedback');
      if (feedback) feedback.textContent = error.message;
      // A declined Drive grant must not prevent opening a persistent local
      // workspace. A temporary session still needs its saved workspace.
      if (workspaceSignIn && !window.HexiGridStandalone?.isTemporarySession?.() &&
          (error.code === 'auth/popup-closed-by-user' || error.code === 'auth/cancelled-popup-request' || error.code === 'auth/popup-blocked' ||
           error.code === 'auth/user-cancelled' || error.body?.code === 'GOOGLE_DRIVE_CONSENT' ||
           error.code === 'GOOGLE_DRIVE_CONSENT' || error.code === 'GOOGLE_DRIVE_CONSENT_REQUIRED' ||
           /Google Drive (?:access|authorization|consent|permission|needs approval)/i.test(error.message))) return false;
    }
    throw error;
  }
};

function retryGoogleWorkspaceOnReconnect() {
  if (document.hidden || navigator.onLine === false) return;
  const pending = window.retryPendingHexiGridGoogleWorkspace?.({ interactive: false });
  if (pending) return pending;
  const gate = document.querySelector('#authGate');
  if (!gate?.classList.contains('hidden') || workspaceRecovery || workspaceSyncInFlight ||
      window.HexiGridPreferences?.getItem('hexigrid-signed-out') === 'yes') return;
  const settings = state.data?.settings;
  // A desktop session can open locally while Firebase is offline. Resume the
  // linked identity through the server's owner check before reading Drive.
  if (!googleAccount && settings?.auth?.googleLinked && !window.HexiGridGoogle?.native) {
    return window.restoreHexiGridGoogle({ googleLinked: true }).then(account => {
      if (account && account === googleAccount && !document.hidden && gate.classList.contains('hidden')) {
        return window.finishHexiGridGoogleSetup(account, { interactive: false });
      }
    }).catch(() => {});
  }
  if (!googleAccount || (!settings?.sync?.canOpenGoogleWorkspace && !settings?.sync?.canRestoreGoogleWorkspace &&
      !workspaceRecoveryIssue)) return;
  return window.finishHexiGridGoogleSetup(googleAccount, { interactive: false }).catch(() => {});
}

document.addEventListener('click', async (event) => {
  const action = event.target.closest('[data-google-action]')?.dataset.googleAction;
  if (!action) return;
  if (action === 'computer') {
    try { await changeComputerDirectory(); }
    catch (error) { renderWorkspaceComputer(error.message); }
    return;
  }
  const feedback = document.querySelector(action === 'history' || action === 'push' ? '#manualBackupFeedback' : '#syncFeedback');
  try {
    if (action === 'connect') {
      const account = await connectGoogle({ force: Boolean(googleAccount) });
      if (account) {
        await refresh({ afterWrite: true });
        await window.finishHexiGridGoogleSetup(account, { workspaceSignIn: true });
      }
    }
    if (action === 'open-workspace') {
      const button = event.target.closest('[data-google-action]');
      if (button.disabled) return;
      button.disabled = true;
      try {
        const account = await connectGoogle({ force: true, openWorkspace: true });
        if (account && await openGoogleWorkspace(account)) await refresh({ afterWrite: true });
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
      window.HexiGridWorkspaceComputers.clear();
      agentProfileSyncNeedsReview = false;
      await refresh({ afterWrite: true });
      const currentFeedback = document.querySelector('#syncFeedback');
      if (currentFeedback) currentFeedback.textContent = 'Agent sync is off. Your local profiles are still available.';
    }
    if (action === 'disconnect' || action === 'switch-owner') {
      if (window.HexiGridGoogle?.native || window.HexiGridStandalone?.isActive?.() || window.HexiGridStandalone?.isTemporarySession?.()) {
        document.querySelector('[data-auth-action="sign-out"]')?.click();
        return;
      }
      const switching = action === 'switch-owner';
      if (!isStandaloneBrowser()) {
        const original = googleAccount;
        const confirmed = await userConfirm(switching ? 'Change Google account?' : 'Disconnect Google?',
          'Your local workspace stays on this computer. The old Drive keeps its encrypted files. Changes only on other devices will not move automatically. Your local passcode will unlock this workspace.' +
          (switching ? ' Disconnect first, then choose the new owner. Canceling sign-in leaves the workspace local.' : ''),
          switching ? 'Disconnect and choose account' : 'Disconnect');
        if (!confirmed || original !== googleAccount) return;
        if (!state.data.settings.auth?.localPasscode) {
          const answer = await window.hexigridModal({ title: 'Keep access to this workspace',
            message: 'Google is your only sign-in. Create a local passcode before disconnecting it.',
            fields: [{ label: 'Local passcode (10+ characters)', type: 'password', required: true },
              { label: 'Confirm passcode', type: 'password', required: true }], accept: 'Create passcode' });
          if (!answer || original !== googleAccount) return;
          if (answer[0] !== answer[1]) throw new Error('The passcodes do not match.');
          const result = await api('/api/auth/setup', { method: 'POST', body: JSON.stringify({ password: answer[0] }) });
          const saved = await window.hexigridModal({ title: 'Save your recovery code',
            message: 'Store this somewhere private. It is shown once and can reset the local passcode.\n\n' + result.recoveryCode, accept: 'I saved it' });
          await refresh({ afterWrite: true });
          if (!saved || original !== googleAccount) return;
        }
        if (workspaceSyncInFlight || agentProfileSyncInFlight) throw new Error('Sync is still running. Try again when it finishes.');
        await api('/api/auth/google', { method: 'DELETE' });
      }
      else if (window.HexiGridGoogle.current()?.uid) await api('/api/agent-profile-sync', { method: 'DELETE' });
      setGoogleAccount(null);
      try { await window.HexiGridGoogle?.disconnect(); }
      finally { await refresh({ afterWrite: true }); renderSync(); }
      if (switching) {
        const account = await connectGoogle({ force: true });
        if (!account) return;
        await refresh({ afterWrite: true });
        await window.finishHexiGridGoogleSetup(account, { workspaceSignIn: true });
      }
    }
  } catch (error) {
    // Sign-in and account changes can replace the feedback element.
    const current = feedback?.id && document.getElementById(feedback.id);
    if (current) current.textContent = error.message;
    notify(error.message, true);
  }
});

function scheduleRenderedWorkspaceSync() {
  if (state.data?.settings?.sync?.workspaceAgentProfilesEnabled) {
    const { agents, rooms, liveTranscripts, settings, media, memories, providers } = state.data;
    const revision = JSON.stringify([
      (agents || []).map(agent => [agent.id, agent.updatedAt, agent.avatarModelId, agent.avatarImage?.length,
        agent.avatarImageRemoved, agent.model, agent.modelReasoningEffort, agent.voiceProfile?.voiceId]),
      (media || []).map(item => [item.id, item.size, item.updatedAt]),
      (memories || []).map(item => [item.id, item.updatedAt, item.status]),
      (providers || []).map(item => [item.id, item.updatedAt, item.name, item.modelIds]),
      (rooms || []).map(room => [room.id, room.name, room.archived, room.memoryProjectId, room.messages?.length,
        room.messages?.at(-1)?.id, room.messages?.at(-1)?.content?.length, room.workMode, room.agentWorkModes,
        room.replyChain?.requestId, room.replyChain?.controlId, room.replyChain?.status, room.replyChain?.index, room.replyChain?.currentAgentId,
        room.syncedReplyStop?.requestId, room.syncedReplyStop?.controlId,
        room.syncedReplyTransferRequest?.transferId, room.syncedReplyTransfer?.request?.transferId, room.syncedReplyProgress?.controlVersion,
        room.messages?.filter(message => message.chatApproval?.reviewId)
          .map(message => [message.id, message.chatApproval.status, Boolean(message.chatApproval.decisionRequested || message.chatApproval.remoteReviewClosed)])]),
      (liveTranscripts || []).map(record => [record.id, record.title, record.entries.length, record.entries.at(-1)?.entryId]),
      settings.assistantModel, settings.modelPolicy, settings.workspaceTheme, settings.communicationGuide,
      settings.owner?.displayName, settings.owner?.avatarImage?.length, settings.owner?.avatarImageRemoved,
      settings.activeGoal?.updatedAt, settings.goalHistory?.length,
    ]);
    if (lastRenderedWorkspaceRevision !== undefined && lastRenderedWorkspaceRevision !== revision) requestWorkspaceSyncSoon();
    lastRenderedWorkspaceRevision = revision;
  } else lastRenderedWorkspaceRevision = undefined;
  scheduleAgentProfileSync();
}

window.addEventListener('hexigrid:rendered', () => {
  renderWorkspaceComputer();
  const panel = document.querySelector('#syncTools');
  if (panel && (!panel.firstChild || ((window.HexiGridGoogle?.native || window.HexiGridStandalone?.isActive?.()) &&
      panel.dataset.localPhone !== String(!state.data?.settings?.sync?.googleWorkspaceRestoreAvailable)))) renderSync();
  renderGoogleSummary();
  scheduleRenderedWorkspaceSync();
});
window.addEventListener('hexigrid:rooms-synced', scheduleRenderedWorkspaceSync);
window.addEventListener('hexigrid:saved-transcripts-changed', scheduleRenderedWorkspaceSync);
window.addEventListener('hexigrid:skills-changed', requestWorkspaceSyncSoon);
window.addEventListener('hexigrid:memory-changed', requestWorkspaceSyncSoon);
window.addEventListener('hexigrid:workspace-file-saved', requestWorkspaceSyncSoon);
window.addEventListener('hexigrid:google-account', () => {
  renderWorkspaceComputer();
  scheduleAgentProfileSync();
});
function refreshComputerShortcut() {
  nextComputerPublish = 0;
  renderWorkspaceComputer();
  requestWorkspaceSyncSoon();
}
window.addEventListener('hexigrid:private-link-changed', refreshComputerShortcut);
window.addEventListener('hexigrid:host-changed', refreshComputerShortcut);
window.addEventListener('hexigrid:workspace-unlocked', () => {
  renderWorkspaceComputer();
  scheduleAgentProfileSync();
  // Sign-in and restored sessions already reconcile after bootstrap.
});
function resumeWorkspaceSync() {
  renderGoogleSummary();
  requestWorkspaceSyncSoon();
  scheduleAgentProfileSync();
}
window.addEventListener('online', resumeWorkspaceSync);
window.addEventListener('online', retryGoogleWorkspaceOnReconnect);
window.addEventListener('offline', resumeWorkspaceSync);
document.addEventListener('visibilitychange', () => {
  resumeWorkspaceSync();
  if (!document.hidden) void retryGoogleWorkspaceOnReconnect();
});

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
  // Keep only the opaque vault selector. Recheck the cached account and
  // require its local passcode before any saved data or Drive sync is opened.
  if (isStandaloneBrowser()) {
    if (!status.googleWorkspace || !status.configured || status.authenticated || status.temporary ||
        !googleReady() || window.HexiGridPreferences?.getItem('hexigrid-signed-out') === 'yes') return null;
    try {
      const timeout = AbortSignal.timeout(5000);
      const account = await Promise.race([window.HexiGridGoogle.prepare(),
        new Promise(resolve => timeout.addEventListener('abort', () => resolve(null), { once: true }))]);
      if (!account?.uid || window.HexiGridGoogle.current()?.uid !== account.uid) return null;
      const selected = await api('/api/auth/workspace', { method: 'POST', body: JSON.stringify({ personal: true, resume: true }) });
      if (!selected.configured || !selected.googleWorkspace || selected.authenticated ||
          window.HexiGridGoogle.current()?.uid !== account.uid) return null;
      setGoogleAccount(account);
      return account;
    } catch { return null; }
  }
  // An origin can hold a Firebase identity from a different local workspace.
  if (!status.googleLinked || !googleReady()) return null;
  const initial = googleAccount;
  const stillRestoring = () => googleAccount === initial && window.HexiGridPreferences?.getItem('hexigrid-signed-out') !== 'yes';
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
    if (!stillRestoring()) return null;
    if (restored) {
      if (window.HexiGridGoogle.current && window.HexiGridGoogle.current()?.uid !== restored.account.uid) return null;
      await api('/api/auth/google/firebase', {
        method: 'POST', body: JSON.stringify({ idToken: restored.idToken, resume: true }), signal, reportConnectivity: false
      });
    }
    if (!stillRestoring()) return null;
    setGoogleAccount(restored?.account);
  }
  catch (error) {
    if (!stillRestoring()) return null;
    setGoogleAccount(null);
    renderSync();
    const message = error?.message || 'Google sign-in could not be completed.';
    const feedback = document.querySelector('#authFeedback');
    if (feedback) feedback.textContent = message;
    const syncFeedback = document.querySelector('#syncFeedback');
    if (syncFeedback) syncFeedback.textContent = message;
    return null;
  }
  renderSync();
  return googleAccount;
}

let googleRestoration;
window.restoreHexiGridGoogle = status => googleRestoration ||= initializeGoogle(status).finally(() => { googleRestoration = null; });
