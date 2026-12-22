async function changeLocalPasscode() {
  const answer = await modalRequest({ title:'Change local passcode', accept:'Change passcode',
    message: isStandaloneBrowser()
      ? 'This changes the passcode for this workspace on this device. Reopen other tabs before saving. Your Google and backup passwords stay the same.'
      : 'Other sessions on this computer will sign out. Your recovery code, Google account and backup passwords stay the same.',
    fields:['Current passcode','New passcode (10+ characters)','Confirm new passcode'].map((label,index) =>
      ({label,type:'password',required:true,minLength:index ? 10 : 1,maxLength:400})) });
  if (!answer) return;
  if (answer[1] !== answer[2]) return notify('The new passcodes do not match.', true);
  try {
    await api('/api/auth/passcode',{method:'PUT',body:JSON.stringify({current:answer[0], password:answer[1]})});
    notify('Local passcode changed.');
    if (!isStandaloneBrowser()) void loadSessions();
  } catch (error) { notify(error.message,true); }
}

function renderSecurity() {
  const root = document.querySelector('#securityTools');
  if (!root || !state.data) return;
  const ready = root.querySelector?.('[data-backup-download]');
  const schedule = state.data.settings.backupSchedule || {};
  const browser = isStandaloneBrowser();
  const rollbackAvailable = state.data.backupRecovery?.localRollbackAvailable === true;
  const workspaceContents = browser
    ? 'chats, profiles, settings, dated memory, saved workspace files, and locally stored media'
    : 'chats, profiles, settings, private files, and dated memory';
  const credentialNotice = browser ? 'Provider keys are device-specific. Add them again after restoring a downloaded backup.' : 'Provider API keys stay in the operating system vault and must be entered again on another device.';
  const rollbackScope = browser ? 'the local workspace' : 'the current HexiGrid records and private app files';
  root.innerHTML = `<div class="eyebrow">SECURITY + RECOVERY</div><h3>Protect and move your local data</h3><p class="panel-copy">Encrypted backups include ${workspaceContents}. ${credentialNotice}${window.HexiGridAndroidWorkspace ? ' Files opened through the Android picker are stored separately by the selected storage provider.' : ''}</p>${browser ? '' : `<div class="security-status"><span class="status-badge ${schedule.enabled ? '' : 'warn'}">${schedule.enabled ? 'SNAPSHOTS ON' : 'SNAPSHOTS OFF'}</span><span>${schedule.enabled ? `Encrypted local snapshot every ${schedule.intervalHours} hours.${schedule.lastRunAt ? ` Last completed ${new Date(schedule.lastRunAt).toLocaleString()}.` : ''}` : 'Optional automatic snapshots stay on this computer and are off by default.'}</span></div>`}<div class="provider-actions"><button class="secondary-button" data-control-action="export-backup">Download encrypted backup</button><button class="secondary-button" data-control-action="import-backup">Restore encrypted backup</button>${browser ? '' : `<button class="secondary-button" data-control-action="backup-schedule">${schedule.enabled ? 'Turn off automatic snapshots' : 'Set up automatic snapshots'}</button>`}</div><input id="backupFile" type="file" accept="application/json,.json" hidden>`;
  // A workspace refresh can rebuild Settings immediately after export.
  if (ready) root.querySelector('.provider-actions').append(ready);
  if (browser ? state.data.settings.auth?.canChangePasscode : state.data.settings.auth?.localPasscode && isHostBrowser()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary-button';
    button.textContent = 'Change local passcode';
    button.onclick = changeLocalPasscode;
    root.querySelector('.provider-actions').prepend(button);
  }
  if (!browser && schedule.enabled) root.insertAdjacentHTML('beforeend', `<section class="backup-recovery" aria-label="Automatic snapshot status"><div><h4>${schedule.lastError ? 'Snapshot needs attention' : 'Automatic snapshots'}</h4><p>${schedule.lastError ? escapeHtml(schedule.lastError) + ' Check the backup folder and disk space, then retry. If the vault passphrase is unavailable, turn snapshots off and set them up again.' : 'Save an encrypted snapshot now without waiting for the next scheduled run.'}</p><p class="microcopy">Folder: ${escapeHtml(schedule.directory || 'Documents/HexiGrid Backups')}${schedule.nextRunAt ? ` &middot; Next attempt: ${escapeHtml(new Date(schedule.nextRunAt).toLocaleString())}` : ''}</p><div class="provider-actions">${typeof window !== 'undefined' && typeof window.hexigridDesktop?.chooseBackupDirectory === 'function' ? '<button class="secondary-button" data-control-action="backup-directory">Change folder</button>' : ''}<button class="secondary-button" data-control-action="backup-snapshot">${schedule.lastError ? 'Retry snapshot now' : 'Save snapshot now'}</button></div></div></section>`);
  root.insertAdjacentHTML('beforeend', `<section class="backup-recovery" aria-label="Restore recovery"><div><h4>Undo the last restore</h4><p>${rollbackAvailable ? `A recovery point is available. Rolling back replaces ${rollbackScope} with its state before the last restore.` : 'No restore recovery point is available. After a successful restore, you can return to the previous HexiGrid data here.'}</p></div><button class="secondary-button" data-control-action="backup-rollback" ${rollbackAvailable ? '' : 'disabled'}>Undo last restore</button></section><p class="backup-safety-note">Restore replaces HexiGrid data on this device. Export a current backup first if you want to keep changes made since the backup. ${browser ? 'This browser vault uses its own backup format. Open phone and standalone browser backups here. For a desktop backup, use the desktop app.' : 'Open desktop backups here. For a phone or standalone browser backup, use Android or a standalone browser. Imported automation stays paused for review. Restored accounts and device connections need review before reuse.'}</p>`);
}

// Manual downloads and Drive history share the same two local file formats.
// Decryption, payload checks and restore approval remain with the active host.
function checkManualBackup(envelope) {
  const standalone = window.HexiGridStandalone?.isActive?.() === true;
  const has = field => typeof envelope?.[field] === 'string' && envelope[field].length > 0;
  const desktop = ['hexigrid-backup', 'aveniq-backup'].includes(envelope?.format) &&
    envelope.kdf === 'scrypt' && envelope.cipher === 'aes-256-gcm' && has('data') && has('tag');
  const browser = envelope?.format === 'hexigrid-browser-vault' && envelope.purpose === 'backup' &&
    envelope.kdf === 'PBKDF2-SHA-256' && envelope.cipher === 'AES-256-GCM' && has('ciphertext');
  if (envelope?.version !== 1 || !has('salt') || !has('iv') || (!browser && !desktop)) {
    throw new Error('This file is not a valid encrypted HexiGrid backup.');
  }
  if (standalone !== browser) {
    const where = desktop ? 'the HexiGrid desktop app' : 'HexiGrid on Android or in a standalone browser';
    throw new Error(`Open this backup in ${where}. To sync across devices, use the same Google account in Connections → Google Drive.`);
  }
}

let preparedBackupUrl;
let backupSession = 0;
function clearPreparedBackup() {
  backupSession++;
  if (preparedBackupUrl) URL.revokeObjectURL(preparedBackupUrl);
  preparedBackupUrl = undefined;
  document.querySelector('[data-backup-download]')?.remove?.();
}

async function makeBackup() {
  const session = backupSession;
  const answer = window.hexigridModal ? await window.hexigridModal({ title: 'Encrypt a local backup', message: 'Save the passphrase somewhere safe. You need it to restore this file; HexiGrid cannot recover it. The backup is downloaded locally and is not uploaded.', accept: 'Create backup', fields: [{ label: 'Backup passphrase', type: 'password', required: true, minLength: 12, description: 'At least 12 characters. Provider and tool credentials are excluded.' }] }) : null;
  const passphrase = answer?.[0];
  if (!passphrase || session !== backupSession) return;
  try {
    const result = await api('/api/backup/export', { method: 'POST', body: JSON.stringify({ passphrase }) });
    if (session !== backupSession) return;
    if (window.HexiGridAndroidBackup) {
      const saved = await window.HexiGridAndroidBackup.save(result.envelope, result.filename);
      notify(saved.saved ? 'Encrypted backup saved.' : 'Backup save cancelled.');
      return;
    }
    const blob = new Blob([JSON.stringify(result.envelope, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    clearPreparedBackup();
    preparedBackupUrl = URL.createObjectURL(blob);
    link.href = preparedBackupUrl;
    link.download = result.filename;
    link.textContent = 'Save encrypted backup';
    link.className = 'secondary-button';
    link.dataset.backupDownload = '';
    document.querySelector('#securityTools .provider-actions').append(link);
    notify('Encrypted backup ready. Choose Save encrypted backup to download it.');
  } catch (error) { notify(error.message, true); }
}

document.addEventListener('click', async (event) => {
  const action = event.target.closest('[data-control-action]')?.dataset.controlAction;
  if (action === 'export-backup') return makeBackup();
  if (action === 'backup-snapshot') {
    const button = event.target.closest('[data-control-action]');
    button.disabled = true; button.textContent = 'Saving snapshot...';
    try {
      await approvedRequest('/api/backup/snapshot', { method: 'POST', body: '{}' }, 'Save an encrypted snapshot in the configured local folder?');
      notify('Encrypted local snapshot saved.');
    } catch (error) { notify(error.message, true); }
    finally { button.disabled = false; await refresh({ afterWrite: true }); }
    return;
  }
  if (action === 'backup-schedule') {
    const button = event.target.closest('[data-control-action]');
    if (button.disabled) return;
    button.disabled = true;
    try {
      const schedule = state.data.settings.backupSchedule || {};
      if (schedule.enabled) {
        const accepted = await window.hexigridModal({ title: 'Turn off automatic snapshots?', message: `Existing encrypted snapshots stay in ${schedule.directory || 'Documents/HexiGrid Backups'}. The saved backup passphrase is removed from the operating-system vault.`, accept: 'Turn off', danger: true });
        if (!accepted) return;
        await approvedRequest('/api/backup/schedule', { method: 'PATCH', body: JSON.stringify({ enabled: false, confirmed: true }) }, 'Turn off automatic local snapshots?');
      } else {
        const answer = await window.hexigridModal({ title: 'Automatic encrypted snapshots', message: 'HexiGrid will save an encrypted snapshot in Documents/HexiGrid Backups. The password is protected by your operating-system vault and is never shown to agents.', accept: 'Enable snapshots', fields: [{ label: 'Backup passphrase (12+ characters)', type: 'password', required: true, minLength: 12 }, { label: 'Frequency', options: ['24 — Daily', '168 — Weekly'] }] });
        if (!answer?.[0]) return;
        await approvedRequest('/api/backup/schedule', { method: 'PATCH', body: JSON.stringify({ enabled: true, passphrase: answer[0], intervalHours: Number(String(answer[1] || '24').split(' — ')[0]), confirmed: true }) }, 'Enable automatic encrypted local snapshots?');
      }
      notify('Automatic snapshot settings updated.');
      await refresh({ afterWrite: true });
    } catch (error) { notify(error.message, true); }
    finally { button.disabled = false; }
    return;
  }
  if (action === 'backup-directory') {
    const button = event.target.closest('[data-control-action]');
    if (button.disabled) return;
    button.disabled = true;
    try {
      const selection = await window.hexigridDesktop?.chooseBackupDirectory?.();
      if (!selection || selection.canceled) return;
      if (!selection.directory) throw new Error('Choose a backup folder on this computer.');
      await approvedRequest('/api/backup/schedule', {
        method: 'PATCH', body: JSON.stringify({ enabled: true, directory: selection.directory, confirmed: true })
      }, `Save future encrypted snapshots in ${selection.directory}?`);
      notify('Backup folder updated.');
      await refresh({ afterWrite: true });
    } catch (error) { notify(error.message, true); }
    finally { button.disabled = false; }
    return;
  }
});

document.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-control-action="import-backup"]');
  if (!button) return;
  event.stopImmediatePropagation();
  try {
    const input = document.querySelector('#backupFile');
    input.value = '';
    let content;
    if (window.HexiGridAndroidBackup?.open) {
      const picked = await window.HexiGridAndroidBackup.open();
      if (!picked?.selected) { notify('Restore cancelled.'); return; }
      content = picked.content;
    } else {
      const file = await new Promise(resolve => { input.onchange = () => resolve(input.files?.[0] || null); input.click(); });
      if (!file) return;
      content = await file.text();
    }
    let envelope;
    try { envelope = JSON.parse(content); }
    catch { throw new Error('This file is not a valid encrypted HexiGrid backup.'); }
    checkManualBackup(envelope);
    const answer = await modalRequest({ title: 'Restore encrypted backup?', message: 'This replaces your local workspace and its files on this device. Provider and tool keys remain device-specific.', accept: 'Restore backup', danger: true, fields: [{ label: 'Backup passphrase', type: 'password', required: true }] });
    if (!answer?.[0]) return;
    await approvedRequest('/api/backup/import', { method: 'POST', body: JSON.stringify({ envelope, passphrase: answer[0], confirmReplace: true,
      ...(window.HexiGridStandalone?.isActive?.() ? { approved: true } : {}),
    }) }, 'Restore this encrypted backup and pause imported automation for review?');
    clearPreparedBackup();
    notify('Backup restored.');
    await refresh({ afterWrite: true });
  } catch (error) { notify(error.message, true); }
}, true);

document.addEventListener('click', async (event) => {
  if (!event.target.closest('[data-control-action="backup-rollback"]')) return;
  event.stopImmediatePropagation();
  const standalone = window.HexiGridStandalone?.isActive?.();
  const accepted = window.hexigridModal && await window.hexigridModal({ title: 'Roll back the last restore?',
    message: standalone ? 'HexiGrid will reopen the local workspace saved immediately before the last restore. This replaces changes made since that restore.'
      : 'HexiGrid will restore the encrypted local state and private files that were present immediately before the last backup restore. Provider and tool secrets remain device-specific.',
    accept: 'Roll back restore', danger: true });
  if (!accepted) return;
  try { await approvedRequest('/api/backup/rollback', { method: 'POST', body: JSON.stringify(standalone ? { approved: true } : {}) }, 'Roll back the last restore and replace the current local state?'); clearPreparedBackup(); notify('The last restore was rolled back.'); await refresh({ afterWrite: true }); }
  catch (error) { notify(error.message, true); }
}, true);
