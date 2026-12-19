const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Device preference only. Never store workspace details, credentials or sessions here.
async function createDesktopHost({ directory, powerSaveBlocker, readLogin, writeLogin }) {
  const file = path.join(directory, 'desktop-host.json');
  let enabled = false, previousLogin = false, blocker, pending, closing = false;
  let readError;
  try {
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    if (typeof saved?.enabled !== 'boolean' || typeof saved.previousLogin !== 'boolean') throw new Error();
    ({ enabled, previousLogin } = saved);
  } catch (error) {
    if (error.code !== 'ENOENT') readError = 'Could not read this device’s host setting. Hosting is off.';
  }

  function awake() {
    return blocker !== undefined && powerSaveBlocker.isStarted(blocker);
  }
  function start() {
    if (awake()) return;
    blocker = powerSaveBlocker.start('prevent-app-suspension');
    if (!awake()) throw new Error('Power request unavailable.');
  }
  function stop() {
    if (awake()) powerSaveBlocker.stop(blocker);
    blocker = undefined;
  }
  // Respect OS changes to login items. Only an explicit owner request can re-enable one.
  if (enabled) {
    try { start(); } catch { /* status reports a failed power request */ }
  }

  async function status(error = readError) {
    let loginEnabled = false;
    try { loginEnabled = await readLogin(); }
    catch { error ||= 'Could not check start at login.'; }
    const active = awake();
    if (enabled && !active) error ||= 'This computer could not prevent idle sleep.';
    if (enabled && !loginEnabled) error ||= 'Start at login is off. Check your system startup settings.';
    return { enabled, loginEnabled, awake: active, ...(error && { error }) };
  }

  async function save(next, restoreLogin) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify({ enabled: next, previousLogin: restoreLogin }), { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, file);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function setLogin(next) {
    await writeLogin(next);
    if (await readLogin() !== next) throw new Error('Start at login did not change.');
  }

  async function change(next) {
    if (typeof next !== 'boolean') return status('Choose whether to host on this computer.');
    if (!next && !enabled) return status();
    let before, changedLogin = false;
    try {
      before = await readLogin();
      const restoreLogin = enabled ? previousLogin : before;
      const target = next || restoreLogin;
      if (next) start();
      if (before !== target) {
        changedLogin = true;
        await setLogin(target);
      }
      if (next !== enabled) await save(next, restoreLogin);
      enabled = next;
      previousLogin = restoreLogin;
      readError = undefined;
      if (!next) stop();
    } catch {
      if (!enabled) stop();
      if (changedLogin) {
        try { await setLogin(before); }
        catch { return status('Could not restore start at login. Check your system startup settings.'); }
      }
      return status('Could not change desktop hosting. Check start at login and power settings.');
    }
    return status();
  }

  // Tray changes and owner IPC must never race while saving the previous login preference.
  function exclusive(action) {
    if (closing || pending) return Promise.reject(new Error('Desktop settings are busy. Try again.'));
    pending = action().finally(() => { pending = undefined; });
    return pending;
  }
  return {
    status,
    setEnabled: next => exclusive(() => change(next)),
    updateLogin: next => exclusive(async () => {
      if (enabled) throw new Error('Turn off desktop hosting before changing start at login.');
      await setLogin(next);
    }),
    async close() {
      closing = true;
      try { await pending; } finally { stop(); }
    }
  };
}

module.exports = { createDesktopHost };
