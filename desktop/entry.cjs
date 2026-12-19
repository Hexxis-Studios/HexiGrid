if (process.argv.includes('--browser-worker')) {
  require('./browser-worker.cjs').runBrowserWorker();
} else {
  const { app, dialog } = require('electron');
  const { startDesktop } = require('./main.cjs');
  const attachOnly = process.argv.includes('--attach-existing');
  startDesktop({ attachOnly, openBrowser: process.argv.includes('--browser') }).catch(error => {
    const reason = {
      SAVED_PORT_BUSY: process.platform === 'linux'
        ? `Local port ${error.port} is busy. In the other HexiGrid window choose HexiGrid → Quit HexiGrid (Ctrl+Q), then reopen. On Chromebook, if no window is available, save all Linux work and shut down the Linux environment before reopening. Your private link was left unchanged.`
        : `Local port ${error.port} is busy. Quit any other HexiGrid window from the system tray, then reopen HexiGrid. Your private link was left unchanged.`,
      ENOSPC: 'The drive is full. Free some disk space and reopen HexiGrid.',
      EACCES: 'Windows denied file access. Check your folder permissions and try again.'
    }[error.code];
    dialog.showErrorBox('HexiGrid', reason || 'HexiGrid could not open its local workspace. Close HexiGrid and try again.');
    app.quit();
  });
}
