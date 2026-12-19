import { encryptBackup, decryptBackup } from './backup.mjs';
import { collectPortableFiles, rollbackPortableFiles } from './portable-files.mjs';
import { beginBackupOperation, configureBackupSchedule, createWholeAppManifest, normalizeBackupSchedule, verifyWholeAppManifest } from './whole-app-backup.mjs';
import { googleWorkspaceFingerprint, validGoogleWorkspaceFileId } from '../public/google-workspace-backup.mjs';

export async function handleBackupRequest(req, res, {
  pathname, method, json, readBody, getState, isHostRequest, authenticatedMemoryOwner, assertCurrentMemoryOwner,
  backupPayload, canOpenGoogleWorkspace, safeEqual, ownerPolicy, stopExecutionForRestore, restoreState, publicState,
  datedMemoryStore, stateStore, localMemoryRag, credentialVault, executeScheduledBackup,
  privateFileRoots, workspaceWelcome, maxBackupBodyBytes, defaultBackupDir,
  cleanString, now, addReceipt, addActivity, saveState
}) {
  if (method === 'POST' && pathname === '/api/backup/export') {
    if (!isHostRequest(req)) return json(res, 403, { error: 'Create encrypted backup files on the computer running HexiGrid.' });
    const body = await readBody(req);
    const googleWorkspace = body.googleWorkspace === true;
    const workspace = getState();
    const owner = googleWorkspace ? authenticatedMemoryOwner(req) : null;
    const subject = workspace.settings.auth?.googleSubject;
    if (googleWorkspace && (!owner || !subject || body.approved !== true)) {
      return json(res, 403, { error: 'Approve workspace sync from your signed-in Google workspace.' });
    }
    if (googleWorkspace && !/^[a-f0-9]{64}$/.test(String(body.passphrase || ''))) {
      return json(res, 400, { error: 'Google workspace sync could not recover its encryption key.' });
    }
    let releaseBackupOperation = null;
    try {
      releaseBackupOperation = beginBackupOperation();
      if (!releaseBackupOperation) return json(res, 409, { error: 'Another backup operation is already in progress. Try again when it finishes.' });
      let fingerprint;
      const payload = await backupPayload(googleWorkspace ? {
        includeAgentLinkCredentials: true,
        captureWorkspaceFingerprint: async snapshot => { fingerprint = await googleWorkspaceFingerprint(snapshot); },
      } : undefined);
      if (googleWorkspace) {
        payload.settings.auth = { googleSubject: subject };
        if (typeof body.theme === 'string' && /^[a-z-]{1,40}$/.test(body.theme)) payload.settings.workspaceTheme = body.theme;
        payload.backup.manifest = createWholeAppManifest(payload);
        const envelope = await globalThis.HexiGridBrowserCrypto.encryptWithPassphrase(payload, body.passphrase, 'google-workspace');
        assertCurrentMemoryOwner(req, owner, workspace);
        if (workspace.settings.auth?.googleSubject !== subject) {
          return json(res, 409, { error: 'The Google account or workspace mode changed.' });
        }
        return json(res, 200, { envelope, fingerprint }, { 'cache-control': 'no-store' });
      }
      verifyWholeAppManifest(payload);
      const envelope = encryptBackup(payload, cleanString(body.passphrase).slice(0, 400));
      const receipt = addReceipt({ action: 'backup:export', capability: 'write_backup', risk: 'medium', status: 'completed', detail: 'An authenticated encrypted backup was created locally. OS-vault secrets were excluded.', source: 'backup' });
      addActivity('security', 'An encrypted local backup was created. OS-stored provider keys were not exported.');
      await saveState();
      return json(res, 200, { envelope, filename: `hexigrid-backup-${new Date().toISOString().slice(0, 10)}.json`, receipt });
    } catch (error) { return json(res, error.status || 400, { error: error.message }); }
    finally { releaseBackupOperation?.(); }
  }
  if (method === 'POST' && pathname === '/api/backup/import') {
    if (!isHostRequest(req)) return json(res, 403, { error: 'Restore encrypted backup files on the computer running HexiGrid.' });
    const body = await readBody(req, maxBackupBodyBytes);
    const googleWorkspace = body.googleWorkspace === true;
    const googleWorkspaceFileId = googleWorkspace ? body.googleWorkspaceFileId : undefined;
    if (googleWorkspaceFileId !== undefined && !validGoogleWorkspaceFileId(googleWorkspaceFileId)) {
      return json(res, 400, { error: 'The Google workspace revision is invalid.' });
    }
    const workspace = getState();
    const owner = authenticatedMemoryOwner(req);
    const googleSubject = workspace.settings.auth?.googleSubject;
    function assertGoogleWorkspaceRestore() {
      assertCurrentMemoryOwner(req, owner, workspace);
      if (!googleSubject || workspace.settings.auth?.googleSubject !== googleSubject) {
        throw Object.assign(new Error('This saved workspace belongs to a different Google account.'), { status: 403 });
      }
      if (!canOpenGoogleWorkspace(workspace) && (body.confirmReplace !== true || body.approved !== true)) {
        throw Object.assign(new Error('This device has a workspace. HexiGrid will merge workspace records here.'), { status: 409 });
      }
    }
    if (!googleWorkspace) {
      if (body.confirmReplace !== true) return json(res, 409, { error: 'Confirm replacement before restoring live app state.', confirmationRequired: true });
      const denied = ownerPolicy('write_workspace', 'high', body.approved);
      if (denied) return json(res, denied.denied ? 403 : 409, denied);
    } else if (!owner) return json(res, 403, { error: 'Sign in as the workspace owner before opening a Google backup.' });
    else if (!canOpenGoogleWorkspace(workspace)) {
      if (body.confirmReplace !== true || body.approved !== true) {
        return json(res, 409, { code: 'WORKSPACE_HAS_LOCAL_DATA', error: 'This device has a workspace. HexiGrid will merge workspace records here.', confirmationRequired: true });
      }
      const denied = ownerPolicy('write_workspace', 'high', true);
      if (denied) return json(res, denied.denied ? 403 : 409, denied);
    }
    let releaseBackupOperation = null;
    try {
      if (googleWorkspace) assertGoogleWorkspaceRestore();
      let incoming;
      const portable = body.envelope?.format === 'hexigrid-browser-vault' && body.envelope.purpose === 'google-workspace';
      try {
        if (portable) {
          const rounds = body.envelope.iterations;
          if (rounds !== globalThis.HexiGridBrowserCrypto.ITERATIONS || typeof body.passphrase !== 'string' ||
              body.passphrase.length < 12 || body.passphrase.length > 400) throw new Error('This workspace backup has an unsupported encryption format.');
          incoming = await globalThis.HexiGridBrowserCrypto.decryptWithPassphrase(body.envelope, body.passphrase, 'google-workspace');
        } else incoming = decryptBackup(body.envelope, cleanString(body.passphrase).slice(0, 400));
      }
      catch (error) {
        if (googleWorkspace && (error.message === 'The passphrase is incorrect or the backup was damaged.' ||
            error.message === 'That passcode is not correct, or the saved browser data is damaged.')) {
          return json(res, 400, { error: error.message, code: 'GOOGLE_WORKSPACE_PASSWORD' });
        }
        throw error;
      }
      if (portable && (!workspace.settings.auth?.googleSubject || !safeEqual(incoming?.settings?.auth?.googleSubject || '', googleSubject) ||
          !Array.isArray(incoming?.agents) || !Array.isArray(incoming?.rooms))) {
        return json(res, 403, { error: 'This backup does not belong to the Google account signed in to this workspace.' });
      }
      const verified = verifyWholeAppManifest(incoming);
      if (googleWorkspace && ((!portable && verified.legacy) || !safeEqual(incoming.settings?.auth?.googleSubject || '', googleSubject))) {
        return json(res, 403, { error: 'This backup does not belong to the Google account signed in to this workspace. Review it in Backup history.' });
      }
      if (portable && incoming.memoryFacts !== undefined) {
        if (!Array.isArray(incoming.memoryFacts)) throw new Error('The backup contains invalid Android memory facts.');
        if (incoming.memoryFacts.length) {
          incoming = { ...incoming, privateFiles: await datedMemoryStore.prepareStandaloneFactsForRestore(incoming.privateFiles, incoming.memoryFacts) };
        }
      }
      releaseBackupOperation = beginBackupOperation();
      if (!releaseBackupOperation) return json(res, 409, { error: 'Another backup operation is already in progress. Try again when it finishes.' });
      if (googleWorkspace) {
        const privateFiles = await collectPortableFiles(privateFileRoots);
        const welcome = Buffer.from(workspaceWelcome).toString('base64');
        if (privateFiles.files.some(file => file.area !== 'workspace' || file.path !== 'Welcome.md' || file.data !== welcome)) {
          return json(res, 409, { code: 'WORKSPACE_HAS_LOCAL_DATA', error: 'This device has local files. HexiGrid will merge workspace records here.' });
        }
        assertGoogleWorkspaceRestore();
      }
      const stopped = await stopExecutionForRestore();
      if (googleWorkspace) assertGoogleWorkspaceRestore();
      await stateStore.writeRestorePoint(structuredClone(getState()));
      if (googleWorkspace) assertGoogleWorkspaceRestore();
      await restoreState(incoming, { googleWorkspace: googleWorkspace || portable, googleWorkspaceFileId });
      getState().recovery.lastRestoreAt = now();
      const receipt = addReceipt({ action: 'backup:import', capability: 'restore_backup', risk: 'high', status: 'completed', detail: `An authenticated encrypted backup was verified locally and restored with automation paused for review. Stopped ${stopped.activeTasks} task run(s), ${stopped.runnerJobsStopped} Runner setup job(s), ${stopped.runnersStopped} Runner process(es), and ${stopped.harnessJobsStopped} harness job(s).`, source: 'backup' });
      addActivity('security', googleWorkspace
        ? 'The encrypted Google workspace was restored. Accounts without a matching device authorization need sign-in.'
        : 'An encrypted local backup was restored. Provider keys must be entered again on this device.');
      await saveState();
      return json(res, 200, { ok: true, state: publicState(), receipt });
    } catch (error) { return json(res, error.status || 400, { error: error.message }); }
    finally { releaseBackupOperation?.(); }
  }
  if (method === 'POST' && pathname === '/api/backup/rollback') {
    if (!isHostRequest(req)) return json(res, 403, { error: 'Roll back a backup restore on the computer running HexiGrid.' });
    if (!getState().recovery?.lastRestoreAt) return json(res, 409, { error: 'There is no recent restore to roll back.' });
    const body = await readBody(req);
    const denied = ownerPolicy('write_workspace', 'high', body.approved);
    if (denied) return json(res, denied.denied ? 403 : 409, denied);
    let releaseBackupOperation = null;
    try {
      releaseBackupOperation = beginBackupOperation();
      if (!releaseBackupOperation) return json(res, 409, { error: 'Another backup operation is already in progress. Try again when it finishes.' });
      if (!getState().recovery?.lastRestoreAt) return json(res, 409, { error: 'There is no recent restore to roll back.' });
      const stopped = await stopExecutionForRestore();
      const previous = await stateStore.readRestorePoint();
      await localMemoryRag.close();
      const files = await rollbackPortableFiles(privateFileRoots);
      await restoreState(previous, { restoreFiles: false, protectImported: false });
      getState().recovery.lastRestoreAt = null;
      addActivity('security', 'The previous local state and private files were restored after the last backup restore.');
      addReceipt({ action: 'backup-rollback', capability: 'restore_backup', risk: 'high', status: 'completed', detail: `Rolled back the last restore across ${files.rolledBack} private data area(s), after stopping ${stopped.activeTasks} task run(s), ${stopped.runnerJobsStopped} Runner setup job(s), ${stopped.runnersStopped} Runner process(es), and ${stopped.harnessJobsStopped} harness job(s).`, source: 'owner' });
      await saveState();
      return json(res, 200, { ok: true, state: publicState() });
    } catch (error) { return json(res, error.status || 400, { error: `The last restore could not be rolled back: ${error.message}` }); }
    finally { releaseBackupOperation?.(); }
  }

  if (method === 'POST' && pathname === '/api/backup/snapshot') {
    if (!isHostRequest(req)) return json(res, 403, { error: 'Save local snapshots on the computer running HexiGrid.' });
    const body = await readBody(req);
    const denied = ownerPolicy('write_workspace', 'medium', body.approved);
    if (denied) return json(res, denied.denied ? 403 : 409, denied);
    try {
      await executeScheduledBackup();
      return json(res, 200, { schedule: getState().settings.backupSchedule });
    } catch (error) { return json(res, error.status || 502, { error: error.message, schedule: getState().settings.backupSchedule }); }
  }
  if (method === 'PATCH' && pathname === '/api/backup/schedule') {
    if (!isHostRequest(req)) return json(res, 403, { error: 'Configure local snapshots on the computer running HexiGrid.' });
    const body = await readBody(req);
    if (body.confirmed !== true) return json(res, 409, { error: 'Confirm this local backup schedule before saving it.', confirmationRequired: true });
    try {
      const currentSchedule = normalizeBackupSchedule(getState().settings.backupSchedule);
      const { schedule, preservePassphrase } = configureBackupSchedule(currentSchedule, body, defaultBackupDir, now());
      if (schedule.enabled && !preservePassphrase) {
        const passphrase = cleanString(body.passphrase).slice(0, 400);
        if (passphrase.length < 12) throw new Error('Use a scheduled-backup passphrase with at least 12 characters.');
        await credentialVault.set('whole-app-backup-passphrase', passphrase);
      } else if (!schedule.enabled) await credentialVault.remove('whole-app-backup-passphrase');
      else if (!await credentialVault.get('whole-app-backup-passphrase')) throw new Error('Set up automatic snapshots again before changing the backup folder.');
      getState().settings.backupSchedule = schedule;
      const action = !schedule.enabled ? 'backup:schedule-disable' : preservePassphrase ? 'backup:schedule-directory-update' : 'backup:schedule-enable';
      const detail = !schedule.enabled
        ? 'Disabled scheduled local snapshots and removed their passphrase from the OS vault.'
        : preservePassphrase
          ? 'Changed the destination for owner-controlled encrypted local snapshots.'
          : `Enabled owner-controlled encrypted local snapshots every ${schedule.intervalHours} hours.`;
      addReceipt({ action, capability: 'write_backup', risk: 'medium', status: 'completed', detail, source: 'backup' });
      await saveState();
      return json(res, 200, { schedule: getState().settings.backupSchedule, defaultDirectory: defaultBackupDir });
    } catch (error) { return json(res, error?.status || 400, { error: error.message }); }
  }
}
