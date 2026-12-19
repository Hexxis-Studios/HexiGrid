const { contextBridge, ipcRenderer } = require('electron');

if (process.argv.includes('--hexigrid-host')) {
  contextBridge.exposeInMainWorld('hexigridHost', Object.freeze({
    status: () => ipcRenderer.invoke('hexigrid:host', 'status'),
    setEnabled: enabled => ipcRenderer.invoke('hexigrid:host', 'setEnabled', enabled)
  }));
}

if (process.argv.includes('--hexigrid-app-update')) {
  contextBridge.exposeInMainWorld('hexigridAppUpdate', action => ipcRenderer.invoke('hexigrid:app-update', action));
}

contextBridge.exposeInMainWorld('hexigridDesktop', Object.freeze({
  chooseVmImage: () => ipcRenderer.invoke('hexigrid:choose-vm-image'),
  chooseProjectDirectory: () => ipcRenderer.invoke('hexigrid:choose-project-directory'),
  games: (action, input) => ipcRenderer.invoke('hexigrid:games', action, input),
  chooseBackupDirectory: () => ipcRenderer.invoke('hexigrid:choose-backup-directory'),
  openGuestWorkspace: () => ipcRenderer.invoke('hexigrid:open-guest-workspace'),
  openGmailAuthorization: url => ipcRenderer.invoke('hexigrid:open-gmail-authorization', url),
  browserBounds: bounds => ipcRenderer.invoke('hexigrid:browser-bounds', bounds),
  browserAction: (tool, input) => ipcRenderer.invoke('hexigrid:browser-action', tool, input)
}));
