(() => {
  const plugin = window.Capacitor?.Plugins?.HexiBackupFile || window.Capacitor?.registerPlugin?.('HexiBackupFile');
  if (!plugin) return;
  window.HexiGridAndroidBackup = Object.freeze({
    save: (envelope, filename) => plugin.save({ content: JSON.stringify(envelope, null, 2), filename }),
    open: () => plugin.open()
  });
})();
