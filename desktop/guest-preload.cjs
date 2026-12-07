const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hexigridGuest', Object.freeze({
  close: () => ipcRenderer.invoke('hexigrid:close-guest-workspace'),
}));
ipcRenderer.on('hexigrid:guest-close-requested', () => window.dispatchEvent(new Event('hexigrid:guest-close-requested')));
