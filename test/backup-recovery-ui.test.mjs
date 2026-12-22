import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { encryptBackup, decryptBackup } from '../lib/backup.mjs';
import '../public/browser-crypto.js';

const source = await readFile(new URL('../public/backup-ui.js', import.meta.url), 'utf8');
function render(available, browser = false, picker = false, scheduleEnabled = false) {
  const root = { innerHTML: '', insertAdjacentHTML(position, value) { this.innerHTML += value; } };
  const ctx = vm.createContext({ document: { querySelector: () => root }, state: { data: { settings: { backupSchedule: { enabled: scheduleEnabled, intervalHours: 24, directory: 'synthetic-folder' } }, backupRecovery: { localRollbackAvailable: available } } }, isStandaloneBrowser: () => browser, escapeHtml: value => String(value),
    window: picker ? { hexigridDesktop: { chooseBackupDirectory() {} } } : {} });
  vm.runInContext(source.slice(0, source.indexOf('async function makeBackup')), ctx);
  ctx.renderSecurity();
  return root.innerHTML;
}
test('restore recovery control is disabled without an authoritative recovery point', () => {
  assert.match(render(false), /data-control-action="backup-rollback" disabled/);
  assert.match(render(false), /No restore recovery point is available/);
  assert.match(render(false), /Imported automation stays paused/);
});
test('desktop and browser recoveries expose only their currently available point', () => {
  for (const browser of [false, true]) {
    const html = render(true, browser);
    assert.match(html, /A recovery point is available/);
    assert.doesNotMatch(html, /data-control-action="backup-rollback" disabled/);
  }
  assert.match(render(true, true), /browser vault uses its own backup format/);
});

test('local backup copy describes encrypted workspace data and excludes device keys', () => {
  const browser = render(false, true);
  assert.match(browser, /Encrypted backups include .*saved workspace files, and locally stored media/);
  assert.match(browser, /Provider keys are device-specific/);
  assert.match(browser, /Download encrypted backup/);
  const desktop = render(false);
  assert.match(desktop, /Encrypted backups include .*private files, and dated memory/);
  assert.match(desktop, /Provider API keys stay in the operating system vault/);
});

test('prepared backups retain a clickable download until replaced and never claim a saved file', async () => {
  const revoked = [], links = [], notices = [];
  let existing;
  const ctx = vm.createContext({
    document: {
      querySelector(selector) { return selector === '#securityTools .provider-actions' ? { append(link) { links.push(link); existing = link; } } : existing; },
      createElement() { return { dataset: {}, remove() { existing = undefined; } }; }
    },
    window: { hexigridModal: async () => ['disposable fixture passphrase'] },
    api: async () => ({ envelope: { data: 'encrypted fixture' }, filename: 'backup.json' }),
    Blob, URL: { createObjectURL: () => `blob:fixture-${links.length}`, revokeObjectURL: value => revoked.push(value) },
    notify: value => notices.push(value)
  });
  vm.runInContext(source.slice(0, source.indexOf("document.addEventListener('click'")), ctx);
  await ctx.makeBackup();
  assert.equal(links[0].download, 'backup.json');
  assert.equal(links[0].textContent, 'Save encrypted backup');
  assert.deepEqual(revoked, []);
  assert.match(notices[0], /ready/);
  assert.doesNotMatch(notices[0], /downloaded/);
  await ctx.makeBackup();
  assert.deepEqual(revoked, ['blob:fixture-0']);
  const actions = { append(link) { existing = link; } };
  const root = { set innerHTML(html) { existing = undefined; }, insertAdjacentHTML() {},
    querySelector: sel => sel === '.provider-actions' ? actions : existing };
  ctx.document.querySelector = sel => sel === '#securityTools' ? root : existing;
  ctx.isStandaloneBrowser = () => true;
  ctx.state = { data: { settings: {} } };
  ctx.renderSecurity();
  assert.equal(existing, links[1]);
  ctx.clearPreparedBackup();
  ctx.renderSecurity();
  assert.equal(existing, undefined);
  assert.deepEqual(revoked, ['blob:fixture-0', 'blob:fixture-1']);
  let finish;
  ctx.api = () => new Promise(resolve => { finish = resolve; });
  const pending = ctx.makeBackup();
  await new Promise(resolve => setImmediate(resolve));
  ctx.clearPreparedBackup();
  finish({ envelope: {}, filename: 'before-lock.json' });
  await pending;
  assert.equal(existing, undefined);
  assert.equal(links.length, 2);
});

test('snapshot failure status is escaped, actionable, and includes retry without claiming completion', () => {
  const root = { innerHTML: '', insertAdjacentHTML(position, value) { this.innerHTML += value; } };
  const ctx = vm.createContext({ document: { querySelector: () => root }, state: { data: { settings: { backupSchedule: { enabled: true, intervalHours: 24, directory: 'synthetic', lastError: '<script>broken</script>' } } } }, window: {}, isStandaloneBrowser: () => false, escapeHtml: value => String(value).replaceAll('<', '&lt;').replaceAll('>', '&gt;') });
  vm.runInContext(source.slice(0, source.indexOf('async function makeBackup')), ctx); ctx.renderSecurity();
  assert.match(root.innerHTML, /Snapshot needs attention/); assert.match(root.innerHTML, /Retry snapshot now/);
  assert.match(root.innerHTML, /&lt;script&gt;/); assert.doesNotMatch(root.innerHTML, /<script>/);
});

test('scheduled snapshot shows a folder chooser only when the native desktop bridge exists', () => {
  assert.match(render(false, false, true, true), /data-control-action="backup-directory">Change folder/);
  assert.doesNotMatch(render(false, false, false), /data-control-action="backup-directory"/);
  assert.doesNotMatch(render(false, true, true), /data-control-action="backup-directory"/);
});

test('manual snapshot failure is shown, button released, and persisted status refreshed', async () => {
  const listeners = [], notices = []; let refreshed = 0;
  const button = { dataset: { controlAction: 'backup-snapshot' }, disabled: false, textContent: '' };
  const ctx = vm.createContext({ document: { addEventListener(type, handler) { listeners.push(handler); } }, window: {}, state: { data: { settings: {} } },
    async approvedRequest() { throw Error('Synthetic disk failure'); }, notify(message, error) { notices.push({ message, error }); }, async refresh() { refreshed++; } });
  vm.runInContext(source, ctx);
  await listeners[0]({ target: { closest() { return button; } } });
  assert.deepEqual(notices, [{ message: 'Synthetic disk failure', error: true }]); assert.equal(button.disabled, false); assert.equal(refreshed, 1);
});

async function scheduleClick({ enabled = false, cancel = false, fail = false } = {}) {
  const listeners = [], notices = [], writes = []; let refreshed = 0;
  const button = { dataset: { controlAction: 'backup-schedule' }, disabled: false };
  const ctx = vm.createContext({ document: { addEventListener(type, handler) { listeners.push(handler); } },
    window: { hexigridModal: async () => cancel ? null : enabled ? true : ['public synthetic backup only', '168 — Weekly'] },
    state: { data: { settings: { backupSchedule: { enabled } } } },
    async approvedRequest(url, options) { writes.push(JSON.parse(options.body)); if (fail) throw Error('Synthetic vault unavailable'); },
    notify(message, error) { notices.push({ message, error }); }, async refresh() { refreshed++; }
  });
  vm.runInContext(source, ctx); await listeners[0]({ target: { closest() { return button; } } });
  return { button, notices, writes, refreshed };
}
for (const enabled of [false, true]) {
  test(`snapshot ${enabled ? 'disable' : 'enable'} failure releases control and reports error`, async () => {
    const result = await scheduleClick({ enabled, fail: true });
    assert.deepEqual(result.notices, [{ message: 'Synthetic vault unavailable', error: true }]);
    assert.equal(result.button.disabled, false); assert.equal(result.refreshed, 0);
  });
  test(`cancelled snapshot ${enabled ? 'disable' : 'enable'} does not save`, async () => {
    const result = await scheduleClick({ enabled, cancel: true });
    assert.equal(result.writes.length, 0); assert.equal(result.notices.length, 0); assert.equal(result.button.disabled, false);
  });
}
test('weekly snapshot setup preserves selected interval and reports only successful save', async () => {
  const result = await scheduleClick();
  assert.equal(result.writes[0].intervalHours, 168); assert.equal(result.writes[0].confirmed, true);
  assert.equal(result.refreshed, 1); assert.equal(result.button.disabled, false);
  assert.deepEqual(result.notices, [{ message: 'Automatic snapshot settings updated.', error: undefined }]);
});

test('changing the backup folder saves the owner-selected path without resetting its passphrase', async () => {
  const listeners = [], notices = [], writes = []; let refreshed = 0;
  const button = { dataset: { controlAction: 'backup-directory' }, disabled: false };
  const ctx = vm.createContext({ document: { addEventListener(type, handler) { listeners.push(handler); } },
    window: { hexigridDesktop: { chooseBackupDirectory: async () => ({ canceled: false, directory: 'C:\\QA\\Encrypted Backups' }) } },
    state: { data: { settings: { backupSchedule: { enabled: true, intervalHours: 168 } } } },
    async approvedRequest(url, options, message) { writes.push({ url, body: JSON.parse(options.body), message }); },
    notify(message, error) { notices.push({ message, error }); }, async refresh() { refreshed++; }
  });
  vm.runInContext(source, ctx);
  await listeners[0]({ target: { closest() { return button; } } });
  assert.equal(writes[0].url, '/api/backup/schedule');
  assert.deepEqual(writes[0].body, { enabled: true, directory: 'C:\\QA\\Encrypted Backups', confirmed: true });
  assert.match(writes[0].message, /C:\\QA\\Encrypted Backups/);
  assert.deepEqual(notices, [{ message: 'Backup folder updated.', error: undefined }]);
  assert.equal(refreshed, 1);
  assert.equal(button.disabled, false);
});

test('cancelled folder picker leaves the schedule unchanged', async () => {
  const listeners = [], writes = [];
  const button = { dataset: { controlAction: 'backup-directory' }, disabled: false };
  const ctx = vm.createContext({ document: { addEventListener(type, handler) { listeners.push(handler); } },
    window: { hexigridDesktop: { chooseBackupDirectory: async () => ({ canceled: true }) } },
    state: { data: { settings: { backupSchedule: { enabled: true, intervalHours: 24 } } } },
    async approvedRequest(url, options) { writes.push(options); }, notify() {}, async refresh() {}
  });
  vm.runInContext(source, ctx);
  await listeners[0]({ target: { closest() { return button; } } });
  assert.equal(writes.length, 0);
  assert.equal(button.disabled, false);
});

test('malformed restore files show a plain-language error before asking for a passphrase', async () => {
  const listeners = [], notices = [];
  const input = { value: 'previous.json', files: [{ text: async () => '{not json' }], click() { this.onchange(); } };
  const button = { dataset: { controlAction: 'import-backup' } };
  let passphrasePrompted = false;
  const ctx = vm.createContext({
    document: { querySelector: () => input, addEventListener(type, handler) { listeners.push(handler); } },
    window: {},
    notify(message, error) { notices.push({ message, error }); },
    async modalRequest() { passphrasePrompted = true; return ['synthetic passphrase']; },
    async approvedRequest() { throw new Error('must not restore malformed data'); },
    async refresh() {}
  });
  vm.runInContext(source, ctx);
  await listeners[1]({ target: { closest: selector => selector === '[data-control-action="import-backup"]' ? button : null }, stopImmediatePropagation() {} });
  assert.equal(input.value, '');
  assert.deepEqual(notices, [{ message: 'This file is not a valid encrypted HexiGrid backup.', error: true }]);
  assert.equal(passphrasePrompted, false);
});

test('the shared file picker accepts actual desktop exports and legacy files only on desktop', async () => {
  const passphrase = 'public-disposable-QA-fixture-only';
  const payload = { agents: [], rooms: [], media: [] };
  const envelope = encryptBackup(payload, passphrase);
  const ctx = vm.createContext({ window: {} });
  vm.runInContext(source.slice(0, source.indexOf('let preparedBackupUrl')), ctx);
  for (const format of [envelope.format, 'aveniq-backup']) {
    const download = { ...envelope, format };
    ctx.checkManualBackup(download);
    assert.deepEqual(decryptBackup(download, passphrase), payload);
  }
  const portable = await globalThis.HexiGridBrowserCrypto.encryptWithPassphrase(payload, passphrase);
  assert.throws(() => ctx.checkManualBackup(portable), /Android or in a standalone browser/);
  ctx.window.HexiGridStandalone = { isActive: () => true };
  ctx.checkManualBackup(portable);
  assert.throws(() => ctx.checkManualBackup(envelope), /desktop app/);
  for (const invalid of [{ ...envelope, tag: '' }, { ...portable, purpose: 'google-workspace' },
    { ...portable, ciphertext: '' }, null]) {
    assert.throws(() => ctx.checkManualBackup(invalid), /not a valid encrypted/);
  }
});

test('Android restore picker cancellation ends without prompting or replacing state', async () => {
  const listeners = [], notices = []; let prompted = false, imported = false;
  const button = { dataset: { controlAction: 'import-backup' } };
  const ctx = vm.createContext({
    document: { querySelector: () => ({ value: '' }), addEventListener(type, handler) { listeners.push(handler); } },
    window: { HexiGridAndroidBackup: { open: async () => ({ selected: false }) } },
    notify(message, error) { notices.push({ message, error }); },
    async modalRequest() { prompted = true; return ['synthetic passphrase']; },
    async approvedRequest() { imported = true; }, async refresh() {}
  });
  vm.runInNewContext(source, ctx);
  await listeners[1]({ target: { closest: () => button }, stopImmediatePropagation() {} });
  assert.deepEqual(notices, [{ message: 'Restore cancelled.', error: undefined }]);
  assert.equal(prompted, false); assert.equal(imported, false);
});

test('Android restore validates the encrypted envelope before confirmation and import', async () => {
  const listeners = [], notices = [], requests = []; let prompted = false, refreshed = 0;
  const envelope = await globalThis.HexiGridBrowserCrypto.encryptWithPassphrase({ format: 'hexigrid-standalone-backup', version: 1, state: { agents: [], rooms: [] } }, 'synthetic passphrase');
  const button = { dataset: { controlAction: 'import-backup' } };
  const ctx = vm.createContext({
    document: { querySelector: () => ({ value: '' }), addEventListener(type, handler) { listeners.push(handler); } },
    window: { HexiGridStandalone: { isActive: () => true }, HexiGridAndroidBackup: { open: async () => ({ selected: true, name: 'fixture.json', content: JSON.stringify(envelope) }) } },
    notify(message, error) { notices.push({ message, error }); },
    async modalRequest(options) { prompted = true; assert.equal(options.title, 'Restore encrypted backup?'); return ['synthetic passphrase']; },
    async approvedRequest(url, options, approval) { requests.push({ url, body: JSON.parse(options.body), approval }); },
    async refresh() { refreshed++; }
  });
  vm.runInNewContext(source, ctx);
  await listeners[1]({ target: { closest: () => button }, stopImmediatePropagation() {} });
  assert.equal(prompted, true); assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/backup/import');
  assert.deepEqual(requests[0].body, { envelope, passphrase: 'synthetic passphrase', confirmReplace: true, approved: true });
  assert.match(requests[0].approval, /pause imported automation/);
  assert.deepEqual(notices, [{ message: 'Backup restored.', error: undefined }]); assert.equal(refreshed, 1);
});
