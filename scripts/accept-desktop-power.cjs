// Run with the repository's Electron binary. No window or login-item changes.
const { app, powerSaveBlocker } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createDesktopHost } = require('../desktop/host.cjs');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hexigrid-power-test-'));
console.log('Power acceptance', process.pid, directory);
app.setPath('userData', directory);
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const id = powerSaveBlocker.start('prevent-app-suspension');
  assert.equal(powerSaveBlocker.isStarted(id), true);
  powerSaveBlocker.stop(id);
  assert.equal(powerSaveBlocker.isStarted(id), false);
  fs.writeFileSync(path.join(directory, 'desktop-host.json'), JSON.stringify({ enabled: true, previousLogin: false }));
  const host = await createDesktopHost({ directory, powerSaveBlocker,
    readLogin: () => app.getLoginItemSettings().openAtLogin });
  try {
    assert.equal((await host.status()).awake, true);
  } finally {
    await host.close();
  }
  assert.equal((await host.status()).awake, false);
  console.log('PASS Electron', process.versions.electron, 'restored and released the idle sleep request');
  app.exit(0);
}).catch(error => { console.error(error.message); app.exit(1); });
