if (process.argv.includes('--browser-worker')) {
  require('./browser-worker.cjs').runBrowserWorker();
} else {
  const { app, dialog } = require('electron');
  const { startDesktop } = require('./main.cjs');
  const attachOnly = process.argv.includes('--attach-existing');
  startDesktop({ attachOnly, openBrowser: process.argv.includes('--browser') }).catch(() => {
    dialog.showErrorBox('HexiGrid', 'HexiGrid could not open its local workspace. Close HexiGrid and try again.');
    app.quit();
  });
}
