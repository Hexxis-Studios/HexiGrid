let authSetupMode = false;
let currentAuthStatus = null;
let pendingGoogleSetup = null;
let pendingGoogleWorkspace = null;
let pendingGoogleWorkspaceAttempt;
const signOutPreference = 'hexigrid-signed-out';
const temporaryGooglePreference = 'hexigrid-android-temporary-session';
const signedOutHere = () => window.HexiGridPreferences?.getItem(signOutPreference) === 'yes';
const desktopGuest = Boolean(window.hexigridGuest);
for (const control of document.querySelectorAll?.('[data-auth-action="open-guest"]') || []) {
  control.hidden = !window.hexigridDesktop?.openGuestWorkspace;
}

function settingUpGoogleOnAndroid() {
  return Boolean(pendingGoogleSetup && authSetupMode && currentAuthStatus?.configured === false &&
    isStandaloneBrowser() && window.HexiGridGoogle?.native);
}

function pinUnlockAvailable() {
  return Boolean(currentAuthStatus?.locked || (isStandaloneBrowser() && currentAuthStatus?.lockPin &&
    !signedOutHere() && window.HexiGridGoogle?.current?.()));
}

function showAuthGate(setup) {
  if (typeof clearSavedProviderEditors === 'function') clearSavedProviderEditors();
  if (typeof clearPreparedBackup === 'function') clearPreparedBackup();
  document.querySelector('#phoneWorkbench')?.close?.();
  window.HexiGridConnections?.clearHealth?.();
  window.HexiGridWorkspaceComputers?.clear();
  authSetupMode = setup === undefined ? authSetupMode : setup;
  const gate = document.querySelector('#authGate');
  if (!gate) return;
  if (typeof showComputerRequest === 'function') showComputerRequest(null);
  if (typeof applyTheme === 'function') applyTheme(undefined, { remember: false });
  const browser = isStandaloneBrowser();
  const google = window.HexiGridGoogle;
  const androidGoogle = browser && google?.native && google.available();
  const googleSetup = settingUpGoogleOnAndroid();
  const browserKey = Boolean(browser && !google?.native && pendingGoogleSetup);
  const deviceChoice = !desktopGuest && !browserKey && google && (google.native ? androidGoogle : browser || window.hexigridDesktop?.openGuestWorkspace);
  const pinUnlock = pinUnlockAvailable();
  const pinForm = googleSetup || pinUnlock;
  const restoring = Boolean(pendingGoogleWorkspace);
  const googleOnly = restoring || desktopGuest || !browserKey && !pinForm && Boolean(browser ? currentAuthStatus?.lockPin || currentAuthStatus?.googleWorkspace :
    !authSetupMode && currentAuthStatus?.googleLinked && !currentAuthStatus?.localPasscode);
  if (typeof setOnboardingVisible === 'function') setOnboardingVisible(false);
  else document.querySelector('#onboarding')?.classList.add('hidden');
  gate.classList.remove('hidden');
  window.HexiGridDestinations?.lock();
  gate.setAttribute?.('aria-hidden', 'false');
  document.body.classList.add('overlay-open');
  document.querySelector('#authTitle').textContent = restoring ? 'Open your Google workspace' : desktopGuest ? 'Shared device' : googleSetup ? 'Set your lock PIN' : pinUnlock ? 'Unlock HexiGrid' :
    googleOnly && browser ? 'Open your Google workspace' : authSetupMode ? 'Create your local passcode' : 'Unlock your workspace';
  document.querySelector('#authCopy').textContent = restoring
    ? 'HexiGrid will check for your saved workspace before opening this device.' : desktopGuest
    ? 'Continue with Google here. This window keeps your workspace only until you sign out or close it.'
    : browserKey ? authSetupMode ? 'Create a local passcode to protect this Google workspace in this browser.'
      : 'Enter the local passcode you created for this Google workspace in this browser.'
    : googleSetup
    ? 'Choose 4 to 12 digits. Your PIN unlocks HexiGrid on this phone, including offline.'
    : pinUnlock ? 'Enter your PIN to unlock this device.'
    : googleOnly && browser ? 'Continue with Google to open this workspace.'
    : androidGoogle ? authSetupMode
      ? 'Create a passcode for a local workspace on this device, or continue with Google to open your Google workspace.'
      : 'Enter your passcode for the local workspace, or continue with Google to open your Google workspace.'
    : authSetupMode && browser && google?.native ? 'This passcode protects your local workspace on this device. Keep it safe. It cannot be recovered.'
    : authSetupMode
    ? browser ? 'This passcode creates the encryption key for data and provider keys saved in this browser. It is never stored and there is no recovery backdoor.' : 'Create a local passcode, or continue with Google to sync your agents.'
    : googleOnly ? 'Continue with the Google account linked to this HexiGrid workspace to unlock it. Your data stays on this computer.'
    : browser ? 'Enter the passcode for your local HexiGrid workspace.' : 'Enter the passcode for this local workspace. Your data stays on the computer running HexiGrid.';
  document.querySelector('#authConfirmWrap').classList.toggle('hidden', !authSetupMode);
  document.querySelector('#authForm').classList.toggle('hidden', googleOnly);
  document.querySelector('#authSubmit').textContent = googleSetup ? 'Set PIN and continue' : authSetupMode ? 'Protect this workspace' : 'Unlock';
  const canUseLocal = !desktopGuest && browser && currentAuthStatus?.googleWorkspace && !browserKey;
  const switchMode = document.querySelector('#authSwitch');
  switchMode.classList.toggle('hidden', restoring || browserKey || !canUseLocal && (googleOnly || Boolean(currentAuthStatus?.configured && !currentAuthStatus.authenticated)));
  switchMode.textContent = canUseLocal ? (currentAuthStatus.localWorkspaceAvailable ? 'Open local workspace' : 'Create a local workspace')
    : authSetupMode ? 'I already have a passcode' : 'Create a local passcode instead';
  const passwordLabel = document.querySelector('#authPasswordLabel');
  if (passwordLabel) passwordLabel.textContent = pinForm ? 'PIN' : 'Local passcode';
  const confirmLabel = document.querySelector('#authConfirmLabel');
  if (confirmLabel) confirmLabel.textContent = googleSetup ? 'Confirm PIN' : 'Confirm passcode';
  const googleButton = document.querySelector('#authGoogle');
  googleButton.textContent = restoring ? 'Retry opening workspace' : 'Continue with Google';
  googleButton.classList.toggle('hidden', !restoring && (browserKey || pinForm || !google || (google.native === true && !google.available())));
  document.querySelector('#authKeepLocalChoice')?.classList.toggle('hidden', restoring || pinForm || !deviceChoice);
  const guestButton = gate.querySelector?.('[data-auth-action="open-guest"]');
  if (guestButton) guestButton.hidden = !window.hexigridDesktop?.openGuestWorkspace || Boolean(deviceChoice && !pinForm) || restoring;
  document.querySelector('#authGoogleRestore')?.classList.toggle('hidden', restoring || pinUnlock || browser || !google || !(authSetupMode || currentAuthStatus?.canOpenGoogleWorkspace));
  document.querySelector('#authLockedSignOut')?.classList.toggle('hidden', !restoring && !pinUnlock && !browserKey);
  const recoveryButton = document.querySelector('#authRecover');
  if (recoveryButton) recoveryButton.hidden = restoring || pinUnlock || browser || authSetupMode || !currentAuthStatus?.recoveryAvailable;
  const password = document.querySelector('#authPassword');
  const confirmation = document.querySelector('#authPasswordConfirm');
  password.autocomplete = authSetupMode ? 'new-password' : 'current-password';
  password.minLength = pinForm ? 4 : 10;
  password.maxLength = pinForm ? 12 : 400;
  password.inputMode = pinForm ? 'numeric' : 'text';
  confirmation.minLength = googleSetup ? 4 : 10;
  confirmation.maxLength = googleSetup ? 12 : 400;
  confirmation.inputMode = googleSetup ? 'numeric' : 'text';
  window.HexiGridInertScopes?.set('auth', true, [gate, document.getElementById?.('offlineState')]);
  const focus = () => {
    if (gate.classList.contains('hidden') || gate.inert) return;
    (googleOnly ? document.querySelector('#authGoogle') : document.querySelector('#authPassword'))?.focus?.({ preventScroll: true });
  };
  const revealed = window.hexigridBoot?.dismissForAuth?.();
  if (revealed?.then) void revealed.then(focus);
  else focus();
}
window.showAuthGate = showAuthGate;

function containAuthTabFocus(event) {
  if (event.key !== 'Tab') return;
  const gate = document.querySelector('#authGate');
  const controls = [...(gate?.querySelectorAll('input,button,a[href],[tabindex]:not([tabindex="-1"])') || [])]
    .filter(control => !control.disabled && control.getClientRects().length);
  if (!controls.length) {
    event.preventDefault();
    return;
  }
  const first = controls[0];
  const last = controls[controls.length - 1];
  if (event.shiftKey && (document.activeElement === first || !gate.contains(document.activeElement))) {
    event.preventDefault();
    last.focus({ preventScroll: true });
  } else if (!event.shiftKey && (document.activeElement === last || !gate.contains(document.activeElement))) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
}
document.querySelector('#authGate')?.addEventListener('keydown', containAuthTabFocus);

function hideAuthGate() {
  const gate = document.querySelector('#authGate');
  if (!gate || gate.classList.contains('hidden')) return;
  gate.classList.add('hidden');
  gate.setAttribute?.('aria-hidden', 'true');
  document.body.classList.remove('overlay-open');
  window.HexiGridInertScopes?.set('auth', false);
  window.dispatchEvent?.(new Event('hexigrid:workspace-unlocked'));
}
window.hideAuthGate = hideAuthGate;

async function initAuth() {
  let status = await api('/api/auth/status');
  if (isStandaloneBrowser() && window.HexiGridGoogle?.native) {
    // The native status check reads the device session without contacting Drive.
    // First launch and local-only upgrades need it before rendering both Google controls.
    await window.restoreHexiGridGoogle?.(status);
    if (status.googleWorkspace && !signedOutHere()) {
      const account = window.HexiGridGoogle.current?.();
      if (account && !status.authenticated && status.configured && !status.lockPin && !status.temporary) {
        try {
          status = await api('/api/auth/workspace', { method: 'POST', body: JSON.stringify({ personal: true, resume: true }) });
        } catch (error) {
          currentAuthStatus = status;
          showAuthGate(false);
          document.querySelector('#authFeedback').textContent = error.message;
          return false;
        }
      } else if (status.lockPin) pendingGoogleSetup = account;
    }
  } else if (isStandaloneBrowser() && !desktopGuest && status.googleWorkspace && status.configured &&
      !status.authenticated && !status.temporary && !signedOutHere()) {
    pendingGoogleSetup = await window.restoreHexiGridGoogle?.(status) || null;
  }
  // The active sign-in has just verified its owner. A second Firebase restore
  // during the first bootstrap can replace that session mid-transfer.
  let restoration;
  if (!pendingGoogleWorkspace && status.googleLinked && !status.locked && !signedOutHere() && !isStandaloneBrowser() && window.restoreHexiGridGoogle) {
    restoration = window.restoreHexiGridGoogle(status);
    if (!status.authenticated && await restoration) status = await api('/api/auth/status');
  }
  currentAuthStatus = status;
  const google = window.HexiGridGoogle;
  document.querySelector('#authGoogle').classList.toggle('hidden', !google || (google.native === true && !google.available()));
  window.hexigridAuthInitialized = true;
  if (status.authenticated) {
    if (!pendingGoogleWorkspace && (status.googleLinked || (status.googleWorkspace && !status.temporary)) && !signedOutHere()) {
      // Desktop identity recovery and local bootstrap can finish in either order.
      const ready = restoration || google?.current?.();
      const startSync = async () => {
        const account = await ready;
        if (account?.uid && google?.current?.()?.uid === account.uid && !signedOutHere() &&
            currentAuthStatus === status && !pendingGoogleWorkspace && state.data?.settings) {
          await window.finishHexiGridGoogleSetup?.(account, { interactive: false });
        }
      };
      const resume = () => { void startSync().catch(() => {}); };
      if (ready && !state.data) window.addEventListener?.('hexigrid:workspace-ready', resume, { once: true });
      else if (ready) resume();
    }
    return true;
  }
  showAuthGate(!status.configured);
  return false;
}
window.checkWorkspaceAuth = initAuth;

let googleSetupInProgress = false;

function retryPendingGoogleWorkspace(options) {
  if (!pendingGoogleWorkspace) return null;
  if (pendingGoogleWorkspaceAttempt) return pendingGoogleWorkspaceAttempt;
  const account = pendingGoogleWorkspace;
  const feedback = document.querySelector('#authFeedback');
  feedback.textContent = 'Checking for your saved workspace…';
  pendingGoogleWorkspaceAttempt = (async () => {
    if (!await refresh()) throw new Error('HexiGrid could not open the workspace. Try again.');
    if (pendingGoogleWorkspace !== account) return false;
    await window.finishHexiGridGoogleSetup?.(account, { workspaceSignIn: true, ...options, reportProgress(message) {
      if (pendingGoogleWorkspace === account) feedback.textContent = message;
    } });
    if (pendingGoogleWorkspace !== account) return false;
    if (window.HexiGridGoogle?.current?.()?.uid !== account.uid) throw new Error('The Google account changed. Sign out to switch accounts.');
    pendingGoogleWorkspace = null;
    googleSetupInProgress = false;
    feedback.textContent = '';
    applyWorkspaceTheme();
    hideAuthGate();
    if (typeof maybeShowOnboarding === 'function') maybeShowOnboarding();
    return true;
  })().catch(error => {
    if (pendingGoogleWorkspace === account) feedback.textContent = error.message;
    return false;
  }).finally(() => { pendingGoogleWorkspaceAttempt = undefined; });
  return pendingGoogleWorkspaceAttempt;
}
window.retryPendingHexiGridGoogleWorkspace = retryPendingGoogleWorkspace;

function openGoogleWorkspaceAfterUnlock(account) {
  pendingGoogleWorkspace = account;
  googleSetupInProgress = true;
  showAuthGate(false);
  return retryPendingGoogleWorkspace();
}
async function submitAuth(event) {
  event.preventDefault();
  const password = document.querySelector('#authPassword').value;
  const feedback = document.querySelector('#authFeedback');
  const pinSetup = settingUpGoogleOnAndroid();
  const usingPin = pinSetup || pinUnlockAvailable();
  const submit = document.querySelector('#authSubmit');
  const switchMode = document.querySelector('#authSwitch');
  if (submit.disabled) return;
  if (usingPin && !/^\d{4,12}$/.test(password)) { feedback.textContent = 'Use a PIN of 4 to 12 digits.'; return; }
  if (authSetupMode && password !== document.querySelector('#authPasswordConfirm').value) {
    feedback.textContent = `The two ${pinSetup ? 'PINs' : 'passcodes'} do not match.`;
    return;
  }
  submit.disabled = switchMode.disabled = true;
  try {
    const result = usingPin
      ? await api('/api/auth/pin', { method: pinSetup ? 'PUT' : 'POST', body: JSON.stringify({ pin: password }) })
      : await api(authSetupMode ? '/api/auth/setup' : '/api/auth/login', { method: 'POST', body: JSON.stringify({ password }) });
    document.querySelector('#authPassword').value = '';
    document.querySelector('#authPasswordConfirm').value = '';
    const account = pendingGoogleSetup;
    pendingGoogleSetup = null;
    // Once unlocked, an existing Personal copy can open offline. First
    // sign-in still waits for its initial restore before showing the app.
    const localCopy = account && isStandaloneBrowser() && !window.HexiGridGoogle?.native &&
      !authSetupMode && currentAuthStatus?.googleWorkspace && !currentAuthStatus.temporary;
    // refreshWorkspace unlocks the UI once the first snapshot is ready.
    // Earlier clicks can otherwise be lost when it restores the startup view.
    if (result.recoveryCode && window.hexigridModal) await window.hexigridModal({ title: 'Save your recovery code', message: `Store this somewhere private. It is shown once and can reset the local passcode.\n\n${result.recoveryCode}`, accept: 'I saved it' });
    if (account && !localCopy) await openGoogleWorkspaceAfterUnlock(account);
    else if (!await refresh() && !feedback.textContent) feedback.textContent = 'Could not load the workspace. Try again.';
  } catch (error) {
    if (document.querySelector('#authGate')?.classList.contains('hidden')) notify(error.message, true);
    else feedback.textContent = error.message;
  } finally { submit.disabled = switchMode.disabled = false; }
}

document.querySelector('#authForm').addEventListener('submit', submitAuth);
document.querySelector('#authSwitch').addEventListener('click', async () => {
  if (!currentAuthStatus?.googleWorkspace) { showAuthGate(!authSetupMode); return; }
  const button = document.querySelector('#authSwitch');
  if (button.disabled) return;
  button.disabled = true;
  try {
    currentAuthStatus = await api('/api/auth/workspace', { method: 'POST', body: JSON.stringify({ local: true }) });
    pendingGoogleSetup = null;
    document.querySelector('#authPassword').value = '';
    document.querySelector('#authPasswordConfirm').value = '';
    document.querySelector('#authFeedback').textContent = '';
    showAuthGate(!currentAuthStatus.configured);
  } catch (error) { document.querySelector('#authFeedback').textContent = error.message; }
  finally { button.disabled = false; }
});

async function submitGoogleAuth(button, openWorkspace = false) {
  const feedback = document.querySelector('#authFeedback');
  if (button.disabled) return;
  if (pendingGoogleWorkspace) {
    button.disabled = true;
    try { await retryPendingGoogleWorkspace(); }
    finally { button.disabled = false; }
    return;
  }
  const remember = document.getElementById?.('authKeepLocal');
  const shared = document.getElementById?.('authShared');
  const chooseDevice = !desktopGuest && (isStandaloneBrowser() || window.hexigridDesktop?.openGuestWorkspace);
  if (chooseDevice && !openWorkspace && shared && !shared.checked && !remember?.checked) {
    feedback.textContent = 'Choose Personal or Shared to continue.';
    remember.focus();
    return;
  }
  button.disabled = true;
  const temporary = desktopGuest || Boolean(chooseDevice && shared?.checked);
  if (remember) remember.disabled = true;
  if (shared) shared.disabled = true;
  feedback.textContent = 'Opening Google account chooser. Choose the owner account, then HexiGrid will finish sign-in automatically.';
  try {
    if (temporary && openWorkspace) {
      feedback.textContent = 'A full restore changes a saved workspace. Choose Personal to restore, or Continue with Google for a temporary session.';
      return;
    }
    if (temporary && !desktopGuest && window.hexigridDesktop?.openGuestWorkspace) {
      await window.hexigridDesktop.openGuestWorkspace();
      feedback.textContent = 'Continue in the shared window. Your personal workspace stays locked here.';
      return;
    }
    const canResume = !isStandaloneBrowser() && Boolean(currentAuthStatus?.canOpenGoogleWorkspace);
    const force = !window.HexiGridGoogle?.native || signedOutHere();
    const firstDesktopSignIn = !isStandaloneBrowser() && authSetupMode;
    const web = isStandaloneBrowser() && !window.HexiGridGoogle?.native;
    const account = await window.connectHexiGridGoogle?.({ unlock: true, force, ...(web ? { temporary } : {}), ...(web || openWorkspace || canResume || firstDesktopSignIn ? { openWorkspace: true } : {}) });
    if (!account) {
      feedback.textContent = '';
      return;
    }
    if (!temporary || window.HexiGridGoogle?.native) window.HexiGridPreferences?.setItem(signOutPreference, 'no');
    if (isStandaloneBrowser()) {
      if (temporary) {
        if (window.HexiGridGoogle?.native) window.HexiGridPreferences?.setItem(temporaryGooglePreference, 'yes');
        currentAuthStatus = await api('/api/auth/workspace', { method: 'POST', body: JSON.stringify({ temporary: true }) });
        await openGoogleWorkspaceAfterUnlock(account);
        return;
      }
      if (window.HexiGridGoogle?.native) {
        window.HexiGridPreferences?.setItem(temporaryGooglePreference, 'no');
        if (!currentAuthStatus?.lockPin || currentAuthStatus?.googleWorkspace) {
          currentAuthStatus = await api('/api/auth/workspace', { method: 'POST', body: JSON.stringify({ personal: true }) });
          if (currentAuthStatus.authenticated) {
            pendingGoogleSetup = null;
            await openGoogleWorkspaceAfterUnlock(account);
            return;
          }
        }
        pendingGoogleSetup = account;
        feedback.textContent = '';
        document.querySelector('#authPassword').value = '';
        document.querySelector('#authPasswordConfirm').value = '';
        showAuthGate(!currentAuthStatus.configured);
        return;
      }
      currentAuthStatus = await api('/api/auth/workspace', { method: 'POST', body: JSON.stringify({ personal: true }) });
      pendingGoogleSetup = account;
      feedback.textContent = '';
      showAuthGate(!currentAuthStatus.configured);
      return;
    }
    if (!openWorkspace && (authSetupMode || canResume)) {
      await openGoogleWorkspaceAfterUnlock(account);
      return;
    }
    if (openWorkspace) {
      feedback.textContent = 'Looking for your encrypted workspace…';
      await window.openHexiGridGoogleWorkspace(account);
    }
    if (await refresh() && !openWorkspace) await window.finishHexiGridGoogleSetup?.(account, { workspaceSignIn: true });
  }
  catch (error) {
    if (document.querySelector('#authGate')?.classList.contains('hidden')) notify(error.message, true);
    else feedback.textContent = error.message;
  }
  finally {
    button.disabled = false;
    if (remember) remember.disabled = false;
    if (shared) shared.disabled = false;
  }
}

document.querySelector('#authGoogle').addEventListener('click', event => submitGoogleAuth(event?.currentTarget || document.querySelector('#authGoogle')));
document.querySelector('#authGoogleRestore')?.addEventListener('click', event => submitGoogleAuth(event?.currentTarget || document.querySelector('#authGoogleRestore'), true));

document.addEventListener?.('click', async event => {
  const button = event.target.closest('[data-auth-action]');
  if (!button || button.disabled) return;
  button.disabled = true;
  try {
    if (button.dataset.authAction === 'open-guest') {
      await window.hexigridDesktop?.openGuestWorkspace();
      return;
    }
    const temporary = window.HexiGridStandalone?.isTemporarySession?.();
    if (button.dataset.authAction === 'sign-out' || temporary) {
      if (temporary && !pendingGoogleWorkspace && !await window.flushHexiGridTemporaryGoogleWorkspace?.()) {
        const discard = await userConfirm('Unsynced workspace changes', 'HexiGrid could not verify that your latest changes reached Google Drive. Sign out and discard changes left on this device?', 'Sign out');
        if (!discard) return;
      }
      await api('/api/auth/logout', { method: 'POST' });
      pendingGoogleWorkspace = null;
      googleSetupInProgress = false;
      if (!temporary || window.HexiGridGoogle?.native) window.HexiGridPreferences?.setItem(signOutPreference, 'yes');
      try {
        await window.signOutHexiGridGoogle?.();
        if (temporary) window.HexiGridPreferences?.setItem(temporaryGooglePreference, 'no');
      }
      finally {
        if (desktopGuest) await window.hexigridGuest.close();
        else location.reload();
      }
      return;
    }
    const status = await api('/api/auth/status');
    if (!isStandaloneBrowser() && status.googleLinked && !status.paired && !status.lockPin) {
      const fields = await window.hexigridModal({ title: 'Set a lock PIN',
        message: 'Choose 4 to 12 digits. This PIN unlocks HexiGrid on this computer while you stay signed in.', accept: 'Set PIN and lock',
        fields: [{ label: 'PIN', type: 'password', required: true, minLength: 4, maxLength: 12 },
          { label: 'Confirm PIN', type: 'password', required: true, minLength: 4, maxLength: 12 }],
      });
      if (!fields) return;
      if (!/^\d{4,12}$/.test(fields[0])) throw new Error('Use a PIN of 4 to 12 digits.');
      if (fields[0] !== fields[1]) throw new Error('The two PINs do not match.');
      await api('/api/auth/pin', { method: 'PUT', body: JSON.stringify({ pin: fields[0] }) });
    }
    const canLock = isStandaloneBrowser() || (status.googleLinked && !status.paired);
    if (window.HexiGridGoogle?.native && status.googleWorkspace && !status.lockPin) window.HexiGridPreferences?.setItem(signOutPreference, 'yes');
    await api(canLock ? '/api/auth/lock' : '/api/auth/logout', { method: 'POST' });
    location.reload();
  } catch (error) {
    if (button.id === 'authLockedSignOut') document.querySelector('#authFeedback').textContent = error.message;
    else notify(error.message, true);
  } finally { button.disabled = false; }
});

if (desktopGuest) window.addEventListener('hexigrid:guest-close-requested', () => {
  if (window.HexiGridStandalone?.isTemporarySession()) document.querySelector('[data-auth-action="sign-out"]')?.click();
  else void window.hexigridGuest.close();
});
